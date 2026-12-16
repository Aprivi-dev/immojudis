import {
  getAiReviewFieldResult,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "./ai-review-guard";
import { formatClock, occupancyLabel } from "./format";
import type { AuctionSale } from "./types";
import { saleSession, saleWindow } from "./sale-window";
import { PARIS_TIME_ZONE, parisDateKey } from "@/lib/paris-time";

export function listingValuationConflict(sale: AuctionSale): string | null {
  const blocks =
    sale.source_blocks &&
    typeof sale.source_blocks === "object" &&
    !Array.isArray(sale.source_blocks)
      ? (sale.source_blocks as Record<string, unknown>)
      : {};
  const detailedTitle = typeof blocks.titre_detail === "string" ? blocks.titre_detail.trim() : "";
  if (
    sale.property_type === "land" &&
    /^(?:un[e]?\s+)?(?:appartement|studio|maison|villa)\b/i.test(detailedTitle)
  ) {
    return `Type de bien contradictoire : la catégorie indique un terrain, mais le titre de la source indique « ${detailedTitle} ». La surface et les références de marché doivent être vérifiées avant tout calcul.`;
  }
  return null;
}

/**
 * Le type de bien est à confirmer : en cours de relecture IA, ou contredit par le titre de la source
 * (`listingValuationConflict`). Le titre de la fiche ne le nomme pas, et rien ne se déduit de lui.
 */
export function propertyTypeToConfirm(
  sale: AuctionSale,
  aiReviewProjections: readonly AiReviewProjectionReadModel[] | null,
  aiReviewStatus: AiReviewRequestStatus,
): boolean {
  return (
    getAiReviewFieldResult(aiReviewProjections, "property.property_type", aiReviewStatus).blocked ||
    Boolean(listingValuationConflict(sale))
  );
}

const months = [
  "janvier",
  "fevrier",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "aout",
  "septembre",
  "octobre",
  "novembre",
  "decembre",
];
const normalize = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

const ISO_DAY = /\b(\d{4})-(\d{2})-(\d{2})\b/;
const FRENCH_DAY =
  /\b(\d{1,2})\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\s+(\d{4})\b/;

/** The day written in a normalized text (ISO first, then French), not yet checked. */
function dayIn(text: string): string | null {
  const iso = ISO_DAY.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const french = FRENCH_DAY.exec(text);
  return french
    ? `${french[3]}-${String(months.indexOf(french[2]) + 1).padStart(2, "0")}-${french[1].padStart(2, "0")}`
    : null;
}

/** Calendar dates only: a visit remains current for its whole published day. */
export function publishedDay(value: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim())) {
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) ? parisDateKey(instant) : null;
  }
  const day = dayIn(normalize(value));
  if (!day) return null;
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day ? day : null;
}

/** Never choose arbitrarily between multiple recipients. The user can edit the suggestion. */
export function listingContactEmail(sale: AuctionSale): string {
  const emails = (value: string) => [
    ...new Set(
      (value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []).map((email) =>
        email.toLowerCase(),
      ),
    ),
  ];
  const explicit = emails(sale.lawyer_contact ?? "");
  if (explicit.length) return explicit.length === 1 ? explicit[0] : "";
  const source = emails(sale.source_description ?? sale.description ?? "");
  return source.length === 1 ? source[0] : "";
}

export function visitHasPassed(value: string, now = new Date()): boolean {
  const day = publishedDay(value);
  return day != null && day < parisDateKey(now);
}

/** Chaque jour écrit dans un texte normalisé. */
const ANY_DAY = new RegExp(`${ISO_DAY.source}|${FRENCH_DAY.source}`, "g");
const WEEKDAY = "(?:(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\\s+)?";
/** La fin d'une proposition d'un texte de visite. */
const CLAUSE_END = "\\s*(?:[,;.()\\n]|$)";
const SENTENCE_BREAK = /[.;!?\n]/;
/** Une négation ou une annulation sous condition (« en cas d'intempéries », « si… ») ne nie rien. */
const CONDITION = /\b(?:si|s['’]il|en cas|sauf)\b/;
const ANYTHING = /(?:)/;

/**
 * Les seules formes qui nient une visite datée, lues autour de son jour : `before` finit juste
 * avant le jour, `after` commence juste après.
 */
const DENIED_DAY: readonly { before: RegExp; after: RegExp }[] = [
  // « Pas de visite le 12 janvier 2027 », « Aucune visite le… », « Vente sans visite le… »
  {
    before: new RegExp(
      `\\b(?:pas\\s+de|aucune|sans)\\s+visites?\\s+(?:prevues?\\s+)?(?:(?:le|du|pour\\s+le)\\s+)?${WEEKDAY}$`,
    ),
    after: ANYTHING,
  },
  // « Visite annulée le 14 janvier 2027 »
  {
    before: new RegExp(`\\bvisites?\\s+annulees?\\s+(?:(?:le|du)\\s+)?${WEEKDAY}$`),
    after: ANYTHING,
  },
  // « Visite du 14 janvier 2027 annulée », en fin de proposition
  {
    before: new RegExp(`\\bvisites?\\s+du\\s+${WEEKDAY}$`),
    after: new RegExp(`^\\s+(?:est\\s+)?annulees?${CLAUSE_END}`),
  },
  // « 12 janvier 2027 : pas de visite », si rien ne suit « visite » dans la proposition
  {
    before: ANYTHING,
    after: new RegExp(`^\\s*[:\\-–]?\\s*(?:pas\\s+de|aucune)\\s+visites?${CLAUSE_END}`),
  },
];

/** Le jour placé entre `before` et `after` (textes normalisés) est nié par une forme sûre, sans condition. */
function dayIsDenied(before: string, after: string): boolean {
  const sentence = `${before.split(SENTENCE_BREAK).at(-1)} ${after.split(SENTENCE_BREAK)[0]}`;
  return (
    !CONDITION.test(sentence) &&
    DENIED_DAY.some((form) => form.before.test(before) && form.after.test(after))
  );
}

/**
 * Le texte nie ou annule chaque visite datée qu'il nomme : « Pas de visite le 12 janvier 2027 »,
 * « Visite annulée le 14 janvier 2027 ». Seules les formes de `DENIED_DAY` nient un jour ; un jour
 * invalide ne compte pas, et un seul jour non nié garde la visite (« Pas de visite le 5 janvier 2027
 * mais visite le 12 janvier 2027 »). Dans le doute, la visite reste.
 */
export function visitIsDenied(value: string): boolean {
  const text = normalize(value);
  const days = [...text.matchAll(ANY_DAY)].filter((day) => publishedDay(day[0]));
  return (
    days.length > 0 &&
    days.every((day) =>
      dayIsDenied(text.slice(0, day.index), text.slice(day.index + day[0].length)),
    )
  );
}

/** Une visite publiée, et si son texte la nie ou l'annule. */
export type PublishedVisit = { text: string; denied: boolean };

/** Une visite publiée, jugée sur son texte (`visitIsDenied`). */
export function publishedVisit(text: string): PublishedVisit {
  return { text, denied: visitIsDenied(text) };
}

/**
 * Le jour d'une visite publiée que son texte ne nie pas ; `null` pour une visite niée ou un jour
 * illisible. La prochaine visite de la fiche, le filtre « visite dans les 7 jours » et le rapport
 * lisent ce jour-là.
 */
export function visitDay(visit: PublishedVisit): string | null {
  return visit.denied ? null : publishedDay(visit.text);
}

const SOURCE_VISIT =
  /\bvisite(?:s)?\s+(?:(?:sur place|pr[ée]vue)\s+)?(?:sur place\s+)?(?:le\s*)?:?\s*((?:(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+)?(\d{1,2}\s+[a-zà-ÿ]+\s+\d{4})[^.\n]{0,60})/gi;

/**
 * La première visite datée de la description que son texte ne nie pas, jugée sur toute la
 * description autour de son jour. Après un jour nié, la recherche reprend juste après lui : la
 * visite qui suit dans le même extrait (« Pas de visite le 5 janvier 2027 mais visite le 12 janvier
 * 2027 ») reste lue. L'extrait ne garde que le créneau : il est rendu déjà jugé, pour ne jamais être
 * rejugé sans ce qui le précède.
 */
export function sourceVisitExcerpt(sale: AuctionSale): PublishedVisit | null {
  const source = sale.source_description ?? sale.description ?? "";
  const visits = new RegExp(SOURCE_VISIT);
  for (let match = visits.exec(source); match; match = visits.exec(source)) {
    const [whole, excerpt, day] = match;
    const start = match.index + whole.length - excerpt.length + excerpt.indexOf(day);
    const end = start + day.length;
    if (!dayIsDenied(normalize(source.slice(0, start)), normalize(source.slice(end)))) {
      return publishedDay(excerpt) ? { text: excerpt.trim(), denied: false } : null;
    }
    visits.lastIndex = end;
  }
  return null;
}

export function listingOccupation(sale: AuctionSale): string {
  if (sale.occupancy_status === "vacant") {
    const text = normalize(sale.source_description ?? sale.description ?? "");
    if (/inoccupe[^.]{0,80}(?:lors|constat|pv|proces.verbal)/.test(text))
      return "Inoccupé au constat";
    if (/\binoccupe(?:e|s|es)?\b/.test(text) && !/\b(?:pas|non)\s+inoccupe/.test(text)) {
      return "Inoccupé selon l’annonce";
    }
    return "Libre selon l’annonce";
  }
  const rawStatus = sale.occupancy_status?.trim() ?? "";
  const normalizedStatus = normalize(rawStatus).replace(/\s+/g, "_");
  if (
    !normalizedStatus ||
    ["unknown", "inconnu", "non_renseigne", "non_precise", "n/a"].includes(normalizedStatus)
  ) {
    return "Non renseignée";
  }
  return occupancyLabel(rawStatus);
}

/**
 * Statuts d'une vente encore ouverte : à venir, reportée ou au statut encore inconnu. Ce sont ceux que
 * montre le catalogue (`statusValuesForSearch`) ; les alertes, la qualité du catalogue et les
 * comparaisons de ventes lisent les mêmes.
 */
export const OPEN_SALE_STATUSES: readonly string[] = ["upcoming", "unknown", "postponed"];

/** Statuts d'une vente interrompue (annulée ou reportée) : la date connue n'est plus celle de la vente. */
export const INTERRUPTED_SALE_STATUSES: readonly string[] = ["cancelled", "canceled", "postponed"];

/** Le libellé d'une vente annulée, reportée ou passée ; `null` pour une vente à venir ou en cours. */
export function saleOverStatus(sale: AuctionSale, now = new Date()): string | null {
  if (["cancelled", "canceled"].includes(sale.status ?? "")) return "Vente annulée";
  if (sale.status === "postponed") return "Vente reportée · nouvelle date à confirmer";
  const schedule = saleWindow(sale) ?? saleSession(sale);
  const elapsed = schedule
    ? now.getTime() >= Date.parse(schedule.closes_at)
    : sale.sale_date && visitHasPassed(sale.sale_date, now);
  if (sale.status === "past" || elapsed)
    return sale.adjudication_price_eur != null
      ? "Date de vente passée · résultat renseigné"
      : "Date de vente passée · résultat à confirmer";
  return null;
}

export function listingSaleStatus(sale: AuctionSale, now = new Date()): string | null {
  const over = saleOverStatus(sale, now);
  if (over) return over;
  const window = saleWindow(sale);
  return window && now.getTime() >= Date.parse(window.opens_at) ? "Enchères en cours" : null;
}

export function saleTimeConflict(sale: AuctionSale): string | null {
  const source = sale.source_description ?? sale.description ?? "";
  const match =
    /adjudication\s+le\s+(\d{1,2}\s+[a-zà-ÿ]+\s+\d{4})\s+[àa]\s+(\d{1,2})\s*[:h]\s*(\d{2})?/i.exec(
      source,
    );
  if (!match || !sale.sale_date || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(sale.sale_date)) return null;
  const date = new Date(sale.sale_date);
  if (!Number.isFinite(date.getTime())) return null;
  const sourceDay = publishedDay(match[1]);
  const sourceTime = `${match[2].padStart(2, "0")}:${match[3] ?? "00"}`;
  if (Number(match[2]) > 23 || Number(match[3] ?? "0") > 59 || !sourceDay) return null;
  const actualTime = new Intl.DateTimeFormat("fr-FR", {
    timeZone: PARIS_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
  return sourceDay !== parisDateKey(date) || sourceTime !== actualTime
    ? `Date ou horaire contradictoire : le texte source indique le ${match[1]} à ${formatClock(match[2], match[3] ?? "00")}. Faites confirmer le rendez-vous par l’organisateur.`
    : null;
}
