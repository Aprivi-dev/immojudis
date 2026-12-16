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

/** The day written in a normalized text (ISO first, then French), and where it starts. */
function dayIn(text: string): { day: string; index: number } | null {
  const iso = ISO_DAY.exec(text);
  if (iso) return { day: `${iso[1]}-${iso[2]}-${iso[3]}`, index: iso.index };
  const french = FRENCH_DAY.exec(text);
  return french
    ? {
        day: `${french[3]}-${String(months.indexOf(french[2]) + 1).padStart(2, "0")}-${french[1].padStart(2, "0")}`,
        index: french.index,
      }
    : null;
}

/** Calendar dates only: a visit remains current for its whole published day. */
export function publishedDay(value: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim())) {
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) ? parisDateKey(instant) : null;
  }
  const day = dayIn(normalize(value))?.day;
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

/** Ce qui sépare deux propositions d'un texte de visite. */
const CLAUSE_BREAK = /[,;.()\n]/;
const VISIT_WORD = /\bvisites?\b/g;
/** Ce qui nie la visite nommée juste après : « pas de visite », « aucune visite », « sans visite ». */
const DENIAL_BEFORE_VISIT = /\b(?:pas\s+de|aucune|sans)\s+$/;
const CANCELLED = /\bannulee?s?\b/;

/**
 * Le texte nie ou annule la visite dans la proposition qui porte son jour : « Pas de visite le
 * 12 janvier 2027 », « Visite annulée le 14 janvier 2027 ». La visite visée est la dernière nommée
 * avant le jour, à défaut la première après : une négation qui vise une autre visite (« Visite le
 * 12 janvier 2027, pas de visite libre ») ne compte pas.
 */
export function visitIsDenied(value: string): boolean {
  for (const clause of normalize(value).split(CLAUSE_BREAK)) {
    const day = dayIn(clause)?.index;
    if (day === undefined) continue;
    if (CANCELLED.test(clause)) return true;
    const words = [...clause.matchAll(VISIT_WORD)];
    const visit =
      words.filter((word) => word.index < day).at(-1) ?? words.find((word) => word.index > day);
    return visit !== undefined && DENIAL_BEFORE_VISIT.test(clause.slice(0, visit.index));
  }
  return false;
}

const SOURCE_VISIT =
  /\bvisite(?:s)?\s+(?:(?:sur place|pr[ée]vue)\s+)?(?:sur place\s+)?(?:le\s*)?:?\s*((?:(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+)?\d{1,2}\s+[a-zà-ÿ]+\s+\d{4}[^.\n]{0,60})/gi;

/**
 * La première visite datée de la description. L'extrait ne garde que le créneau : une mention niée
 * (« Pas de visite le 12 janvier 2027 ») est donc écartée sur sa proposition entière.
 */
export function sourceVisitExcerpt(sale: AuctionSale): string | null {
  const source = sale.source_description ?? sale.description ?? "";
  for (const match of source.matchAll(SOURCE_VISIT)) {
    const before = source.slice(0, match.index).split(CLAUSE_BREAK).at(-1);
    if (visitIsDenied(`${before}${match[0]}`)) continue;
    return publishedDay(match[1]) ? match[1].trim() : null;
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
