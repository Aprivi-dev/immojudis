export type FlattenedValue = {
  path: string;
  value: unknown;
};

/**
 * Flattens nested source blocks while preserving the original property path.
 * Arrays use bracket notation so callers can keep their existing labels.
 */
export function flattenKeyValues(value: unknown, path = ""): FlattenedValue[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => flattenPrimitiveOrObject(item, `${path}[${index}]`));
  }

  return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
    flattenPrimitiveOrObject(item, path ? `${path}.${key}` : key),
  );
}

function flattenPrimitiveOrObject(value: unknown, path: string): FlattenedValue[] {
  if (value && typeof value === "object") return flattenKeyValues(value, path);
  return [{ path, value }];
}

export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Phrases d'un texte brut. Un simple retour à la ligne au milieu d'une phrase (PDF) ne la coupe pas, ni le
 * point d'une abréviation (« M. », « Me. »), ni celui d'un montant ou d'une date (« 1.200 », « 03.03.2021 »).
 */
export function splitSentences(text: string): string[] {
  return text.split(
    /(?<=[.;!?])(?<!(?<!\p{L})(?:MM?|Mme|Mlle|Mr|Me|art|env)\.)\s+|\n\s*\n|\n(?=\s*[-•*\p{Lu}])/u,
  );
}

/** Le début d'un texte, sans son dernier mot s'il est coupé. */
function wholeWords(text: string, length: number): string {
  return text.length <= length ? text : text.slice(0, length).replace(/\s+\S*$/, "");
}

/**
 * Un texte trop long, réduit à partir de la première phrase que `found` reconnaît (sinon du début) et coupé en fin
 * de phrase ou de mot ; « … » marque chaque coupe. Une phrase reconnue plus longue que la place avance de mot en
 * mot, jusqu'à ce que l'extrait le soit aussi.
 */
export function excerpt(
  value: string,
  found: (text: string) => boolean = () => false,
  maxLength = 180,
): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) return text;
  const sentences = splitSentences(text);
  const recognized = sentences.findIndex(found);
  const shown = sentences.slice(Math.max(0, recognized));
  // « … » de chaque côté.
  const length = maxLength - 3;
  if (recognized >= 0 && shown[0]!.length > length) {
    const words = shown[0]!.split(" ");
    const from = words.findIndex((_, index) =>
      found(wholeWords(words.slice(index).join(" "), length)),
    );
    if (from > 0) shown[0] = words.slice(from).join(" ");
  }
  const rest = shown.join(" ");
  const lead = rest.length < text.length ? "… " : "";
  if (lead.length + rest.length <= maxLength) return `${lead}${rest}`;

  let whole = "";
  for (const sentence of shown) {
    const longer = whole ? `${whole} ${sentence}` : sentence;
    if (longer.length >= length) break;
    whole = longer;
  }
  if (whole.length >= maxLength / 2) return `${lead}${whole} …`;
  return `${lead}${wholeWords(rest, length).replace(/[\s,;:–—-]+$/, "")}…`;
}

export function dedupeNormalizedStrings(values: string[]): string[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = normalizeText(value);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const FAR = "(?<!\\b(?:non|pas|peu|pas (?:si|tres|trop)) )(?:loin|eloignee?s?|ecart|abri)";
const DENIAL = `(?:sans|ni|non|pas|peu|hors|absence|aucune?s?|${FAR})`;
const BETWEEN =
  "(?:de|du|des|d|la|le|les|l|une?|tout|toute?s?|tous|trop|tres|si|probleme|source|(?:vis-a-vis|bruit|nuisances?) ou)";

/**
 * Le motif, sauf derrière une négation ou un éloignement : « sans vis-à-vis », « à l'écart du bruit ».
 * À chercher dans un texte passé par `normalizeText`.
 */
export function affirmed(pattern: RegExp): RegExp {
  return new RegExp(`(?<!\\b${DENIAL} (?:${BETWEEN} ){0,6})(?:${pattern.source})`, pattern.flags);
}

export function matchesAnyPattern(definition: { patterns: RegExp[] }, text: string): boolean {
  const normalized = normalizeText(text);
  return definition.patterns.some((pattern) => pattern.test(normalized));
}

/** Un indice et ce que l'écran montre à la place, posé par `asShown` une fois les doublons écartés. */
export type FoundItem<T> = T & { shown?: Partial<T> };

export function asShown<T extends object>({ shown, ...item }: FoundItem<T>): T {
  return { ...item, ...shown } as T;
}

/** Une preuve par statut, extrait (sans accents ni casse) et provenance : la première est gardée. */
export function dedupeEvidence<T extends { status: string; excerpt: string; source: string }>(
  evidence: T[],
): T[] {
  const byKey = new Map<string, T>();
  for (const item of evidence) {
    const key = `${item.status}-${normalizeText(item.excerpt)}-${item.source}`;
    if (!byKey.has(key)) byKey.set(key, item);
  }
  return [...byKey.values()];
}
