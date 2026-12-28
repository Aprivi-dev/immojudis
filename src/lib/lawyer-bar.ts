import { findCnbBarAssociation } from "@/lib/cnb-directory";
import { normalizeBarKey } from "@/lib/cnb-open-data";

/**
 * Bar-association rules for lawyer suggestions (plan P4-13). Only a lawyer registered at the bar of
 * the tribunal judiciaire that holds the sale may be proposed, and never the lawyer who is
 * prosecuting the sale (conflict of interest). No postal-code, city or department fallback.
 */

export function resolveCnbDatasetBarKey(value: string | null | undefined): string | null {
  const officialBar = findCnbBarAssociation(value);
  const datasetLabel = officialBar?.label.replace(/\s*\([^)]+\)\s*/g, " ") ?? value;
  const normalized = normalizeBarKey(datasetLabel);
  if (normalized === "thonon les bains du leman et du genevois") {
    return "thonon les bains leman et genevois";
  }
  return normalized;
}

/**
 * Same key, only when it is the key of a known bar: `null` means "cannot tell", where
 * `resolveCnbDatasetBarKey` keeps the unknown text so that it still compares with itself.
 * "Saint-Denis" alone names two bars (La Réunion and Seine-Saint-Denis): it cannot tell either.
 */
export function recognizedBarKey(value: string | null | undefined): string | null {
  if (normalizeBarKey(value) === "saint denis") return null;
  const key = resolveCnbDatasetBarKey(value);
  // The CNB directory does not know the open data name of Thonon, whose key is nevertheless right.
  const known = findCnbBarAssociation(value) ?? key === resolveCnbDatasetBarKey("Thonon-les-Bains");
  return known ? key : null;
}

/**
 * Bar of a "Tribunal judiciaire de X" (or "TJ X", former TGI) label. Returns null when the label
 * does not name the seat: the sale's own city is deliberately NOT used as a fallback.
 *
 * A hyphen inside a word belongs to the seat (Aix-en-Provence, Saint-Étienne, Bourg-en-Bresse…).
 * Only a hyphen followed by a space (or ending the label), or an en / em dash, separates a detail
 * from the seat ("TJ de Paris — saisie immobilière", "TJ de Lyon - audience du 3 mars",
 * "Tribunal judiciaire de Lyon- audience").
 * Some reference names repeat the court type ("TJ Tribunal judiciaire du Mans"): the leading "TJ"
 * is then ignored.
 */
export function tribunalBarAssociation(tribunal: string | null | undefined): string | null {
  const label = tribunal?.trim().replace(/^(?:tj|tgi)\s+(?=tribunal\b)/i, "");
  if (!label) return null;
  const match = label.match(
    /(?:tribunal\s+(?:judiciaire|de\s+grande\s+instance|de\s+premi[eè]re\s+instance)|\btj\b|\btgi\b)\s+(?:de\s+|du\s+|des\s+|d[’']\s*)?([^,;()]+?)(?:\s*-(?=\s|$)|\s*[–—]|$)/i,
  );
  const city = match?.[1]?.replace(/\s+/g, " ").trim();
  return city ? city : null;
}

/**
 * Bar of the court seated in a city. The court of Seine-Saint-Denis is named Bobigny: a court of
 * "Saint-Denis" is always the one of La Réunion.
 */
function courtSeatBar(seat: string | null): string | null {
  // Read without `normalizeBarKey`: its module is far too heavy for the pages of the browser.
  return seat && /^(?:saint|st)[^a-z0-9]+denis$/i.test(seat) ? "Saint-Denis-de-La-Réunion" : seat;
}

/**
 * Bar of the tribunal that holds a sale, for whoever proposes or recognises lawyers.
 * `tribunalBarAssociation` keeps the bare name of the seat, because stored keys are derived from it.
 */
export function saleTribunalBar(tribunal: string | null | undefined): string | null {
  return courtSeatBar(tribunalBarAssociation(tribunal));
}

/** Bar of a tribunal of the reference table: the seat its name gives, else its city. */
export function referenceTribunalBar(
  tribunal: { canonical_name: string | null; city: string | null } | null,
): string | null {
  return saleTribunalBar(tribunal?.canonical_name) ?? courtSeatBar(tribunal?.city?.trim() || null);
}

export function isSameBar(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const leftKey = resolveCnbDatasetBarKey(left);
  const rightKey = resolveCnbDatasetBarKey(right);
  return Boolean(leftKey && rightKey && leftKey === rightKey);
}

const TITLE_WORDS =
  /\b(?:ma[iî]tres?|mes|me|mme|madame|monsieur|mr|m|cabinet|selarl|selas|scp|aarpi|sarl|sas|associ[ée]s?|avocats?|et|&)\b/g;

export function normalizeLawyerIdentity(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(TITLE_WORDS, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * True when a candidate lawyer is (or belongs to the firm of) the lawyer named on the sale as the
 * prosecuting party. Comparison ignores titles, accents, order of words and legal-form words.
 */
export function isProsecutingLawyer(
  candidate: { displayName?: string | null; firmName?: string | null },
  prosecutingLawyerName: string | null | undefined,
): boolean {
  const prosecuting = normalizeLawyerIdentity(prosecutingLawyerName);
  if (prosecuting.length < 4) return false;
  const prosecutingTokens = new Set(prosecuting.split(" ").filter((token) => token.length > 1));
  return [candidate.displayName, candidate.firmName].some((name) => {
    const normalized = normalizeLawyerIdentity(name);
    if (normalized.length < 4) return false;
    if (normalized === prosecuting) return true;
    if (normalized.includes(prosecuting) || prosecuting.includes(normalized)) return true;
    const tokens = normalized.split(" ").filter((token) => token.length > 1);
    return (
      tokens.length >= 2 &&
      tokens.every((token) => prosecutingTokens.has(token)) &&
      prosecutingTokens.size <= tokens.length + 1
    );
  });
}

/** Eligibility of one lawyer for one sale: same bar as the tribunal, not the prosecuting lawyer. */
export function isLawyerEligibleForSale({
  lawyer,
  saleBar,
  prosecutingLawyerName,
}: {
  lawyer: {
    displayName?: string | null;
    firmName?: string | null;
    barAssociation?: string | null;
  };
  saleBar: string | null;
  prosecutingLawyerName: string | null | undefined;
}): boolean {
  if (!saleBar) return false;
  if (!isSameBar(lawyer.barAssociation, saleBar)) return false;
  return !isProsecutingLawyer(lawyer, prosecutingLawyerName);
}
