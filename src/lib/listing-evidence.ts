import {
  getAiReviewFieldResult,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "./ai-review-guard";
import { formatClock, occupancyLabel } from "./format";
import type { AuctionSale } from "./types";
import { saleAppliedSchedule, saleWindow } from "./sale-window";
import { isPastLocalDay, localDateKey, localDateKeyOrNull, localToday } from "@/lib/paris-time";
import { postponedSaleLabel } from "@/lib/postponed-sale";
import { clockZone, saleTimeZone } from "@/lib/sale-timezone";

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

/**
 * Calendar dates only: a visit remains current for its whole published day. An instant is read where the
 * sale takes place (`saleTimeZone`), in Paris without a zone.
 */
export function publishedDay(value: string, timeZone?: string): string | null {
  const written = value.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(written)) {
    // Le texte, pas un `Date` : son décalage distingue 20 h aux Antilles d'un jour seul (`isDayOnly`).
    return localDateKeyOrNull(written, timeZone);
  }
  const text = normalize(value);
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  const french =
    /\b(\d{1,2})\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\s+(\d{4})\b/.exec(
      text,
    );
  const day = iso
    ? `${iso[1]}-${iso[2]}-${iso[3]}`
    : french
      ? `${french[3]}-${String(months.indexOf(french[2]) + 1).padStart(2, "0")}-${french[1].padStart(2, "0")}`
      : null;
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

export function visitHasPassed(value: string, now = new Date(), timeZone?: string): boolean {
  const day = publishedDay(value, timeZone);
  return day != null && day < localToday(now, timeZone);
}

export function sourceVisitExcerpt(sale: AuctionSale): string | null {
  const source = sale.source_description ?? sale.description ?? "";
  const match =
    /\bvisite(?:s)?\s+(?:(?:sur place|pr[ée]vue)\s+)?(?:sur place\s+)?(?:le\s*)?:?\s*((?:(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+)?\d{1,2}\s+[a-zà-ÿ]+\s+\d{4}[^.\n]{0,60})/i.exec(
      source,
    );
  return match && publishedDay(match[1]) ? match[1].trim() : null;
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

export const CANCELLED_SALE_LABEL = "Vente annulée";
export const PASSED_SALE_LABEL = "Date de vente passée · résultat à confirmer";

/**
 * Une vente ouverte aux offres finit à l'heure de sa clôture ; une audience au tribunal, avec son jour,
 * comme dans « Mon planning » : l'heure de fin publiée n'est qu'un créneau.
 */
function saleHasElapsed(sale: AuctionSale, now: Date): boolean {
  const timeZone = saleTimeZone(sale);
  const closesAt = saleAppliedSchedule(sale)?.closes_at;
  if (closesAt && sale.sale_venue_type !== "tribunal") return now.getTime() >= Date.parse(closesAt);
  return isPastLocalDay(sale.sale_date ?? closesAt, timeZone, now);
}

/** Le libellé d'une vente annulée, reportée ou passée ; `null` pour une vente à venir ou en cours. */
export function saleOverStatus(sale: AuctionSale, now = new Date()): string | null {
  if (["cancelled", "canceled"].includes(sale.status ?? "")) return CANCELLED_SALE_LABEL;
  if (sale.status === "postponed") {
    return postponedSaleLabel(sale.postponed_new_date, saleTimeZone(sale), now);
  }
  if (sale.status === "past" || saleHasElapsed(sale, now))
    return sale.adjudication_price_eur != null
      ? "Date de vente passée · résultat renseigné"
      : PASSED_SALE_LABEL;
  return null;
}

export function listingSaleStatus(sale: AuctionSale, now = new Date()): string | null {
  const over = saleOverStatus(sale, now);
  if (over) return over;
  const window = saleWindow(sale);
  // Des offres closes avant une séance à venir ne sont plus en cours.
  return window &&
    now.getTime() >= Date.parse(window.opens_at) &&
    now.getTime() < Date.parse(window.closes_at)
    ? "Enchères en cours"
    : null;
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
  const timeZone = saleTimeZone(sale);
  const actualTime = new Intl.DateTimeFormat("fr-FR", {
    timeZone: clockZone(date, timeZone),
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
  return sourceDay !== localDateKey(date, timeZone) || sourceTime !== actualTime
    ? `Date ou horaire contradictoire : le texte source indique le ${match[1]} à ${formatClock(match[2], match[3] ?? "00")}. Faites confirmer le rendez-vous par l’organisateur.`
    : null;
}
