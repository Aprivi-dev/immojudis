import { summaryDueDate } from "@/lib/format";
import {
  isPastLocalDay,
  localDateKey,
  localDateKeyOrNull,
  localMidnightUtc,
  localToday,
} from "@/lib/paris-time";
import { saleTimeZone } from "@/lib/sale-timezone";
import type { AuctionSale } from "./types";

/** Explicit source timestamps only; a court audience slot is not a bidding window. */
export function saleWindow(
  sale: Pick<AuctionSale, "sale_procedure">,
): { opens_at: string; closes_at: string } | null {
  return parseSaleWindow(sale.sale_procedure?.sale_window);
}

export function saleSession(
  sale: Pick<AuctionSale, "sale_procedure">,
): { opens_at: string; closes_at: string } | null {
  return parseSaleWindow(sale.sale_procedure?.sale_session);
}

export function parseSaleWindow(value: unknown): { opens_at: string; closes_at: string } | null {
  const { opens_at, closes_at } = (value ?? {}) as Record<string, unknown>;
  const zoned = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (typeof opens_at !== "string" || typeof closes_at !== "string") return null;
  if (!zoned.test(opens_at) || !zoned.test(closes_at)) return null;
  // Faux aussi pour une date illisible (`NaN`).
  return Date.parse(closes_at) > Date.parse(opens_at) ? { opens_at, closes_at } : null;
}

type DatedSale = Pick<AuctionSale, "sale_date" | "sale_procedure"> & {
  sale_venue_type?: string | null;
};

/**
 * Fin de la vente d'après ses calendriers, du plus sûr au moins sûr : le premier lisible qui s'applique.
 * Sur un seul jour du lieu, sa fin. Sur plusieurs jours, sa clôture (`closing`), sauf quand ces jours ne
 * sont pas une période d'offres (audience au tribunal qui passe minuit) ou quand `sale_date` tombe un
 * troisième jour : la source a alors donné une date de séance propre, que la vente garde.
 */
export function saleScheduleEnd(
  sale: DatedSale,
  schedules: readonly unknown[],
): { at: string; closing: boolean } | null {
  const timeZone = saleTimeZone(sale);
  for (const value of schedules) {
    const schedule = parseSaleWindow(value);
    if (!schedule) continue;
    const at = saleEndDate(schedule.closes_at, timeZone);
    const opening = localDateKey(schedule.opens_at, timeZone);
    const closing = localDateKey(at, timeZone);
    if (opening === closing) return { at, closing: false };
    if (sale.sale_venue_type === "tribunal") continue;
    // Le jour brut pour l'ouverture ; pour la clôture, aussi le jour qu'un 0 h 00 achève.
    const saleDay = localDateKeyOrNull(sale.sale_date, timeZone);
    const known = !saleDay || saleDay === opening || saleDay === closing;
    if (!known && ![closing, at].includes(saleEndDate(sale.sale_date as string, timeZone)))
      continue;
    return { at, closing: true };
  }
  return null;
}

/**
 * Cet instant écrit à l'heure d'un lieu, avec son décalage (« 2027-01-14T20:00:00-04:00 ») : une clôture
 * à minuit UTC n'y passe pas pour un jour sans heure (`isDayOnly`).
 */
function writtenAt(instant: Date, timeZone: string): string {
  const wall = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    dateStyle: "short",
    timeStyle: "medium",
  })
    .format(instant)
    .replace(" ", "T");
  const seconds = Math.floor(instant.getTime() / 1000);
  const minutes = (Date.parse(`${wall}Z`) / 1000 - seconds) / 60;
  const offset = new Date(Math.abs(minutes) * 60_000).toISOString().slice(11, 16);
  return `${wall}${minutes < 0 ? "-" : "+"}${offset}`;
}

/**
 * Fin publiée d'une vente. À 0 h 00 pile (à Paris, ou sur le lieu de la vente : `saleTimeZone`), elle
 * appartient au jour qui s'achève et s'écrit comme lui, sans heure (`AAAA-MM-JJ`). Outre-mer, toute autre
 * fin a une heure, même à minuit UTC : elle s'écrit à l'heure du lieu, avec son décalage (`isDayOnly`).
 */
export function saleEndDate(closesAt: string, timeZone?: string): string {
  const instant = new Date(closesAt);
  const midnight = localMidnightUtc(localToday(instant, timeZone), timeZone);
  if (instant.getTime() === midnight.getTime()) {
    return localToday(new Date(instant.getTime() - 1), timeZone);
  }
  return timeZone ? writtenAt(instant, timeZone) : closesAt;
}

/**
 * Clôture d'une vente ouverte aux offres sur plusieurs jours ; `null` pour toutes les autres,
 * qui suivent leur date de vente (`sale_date`).
 */
export function saleClosesAt(sale: DatedSale): string | null {
  const { sale_window, sale_session } = sale.sale_procedure ?? {};
  const end = saleScheduleEnd(sale, [sale_window, sale_session]);
  return end?.closing ? end.at : null;
}

/** La date qu'une vente affiche et qui la classe à venir ou passée. */
export type SaleDueDate = {
  date: string | null;
  /** La date est une clôture (`saleClosesAt`), pas le jour de la vente : l'écran le dit. */
  closing: boolean;
  /** Fuseau du lieu de la vente (`saleTimeZone`) ; absent à l'heure de Paris. */
  timeZone?: string;
};

export function saleDueDate(sale: DatedSale): SaleDueDate {
  return summaryDueDate({
    saleDate: sale.sale_date,
    closesAt: saleClosesAt(sale),
    timeZone: saleTimeZone(sale),
  });
}

/** Une clôture est passée à son heure ; sans heure, comme un jour de vente, au minuit qui suit. */
export function isPastDueDate(
  { date, closing, timeZone }: SaleDueDate,
  now: Date = new Date(),
): boolean {
  return closing && date?.includes("T")
    ? Date.parse(date) <= now.getTime()
    : isPastLocalDay(date, timeZone, now);
}

/** Eligibility for the active-offer comparison, independent of similarity. */
export function isActiveComparableSale(sale: AuctionSale, now = new Date()): boolean {
  if (
    ["cancelled", "canceled", "postponed", "withdrawn", "past", "adjudicated", "sold"].includes(
      (sale.status ?? "").toLowerCase(),
    )
  )
    return false;
  const schedule = saleWindow(sale) ?? saleSession(sale);
  if (schedule) return Date.parse(schedule.closes_at) > now.getTime();
  if (!sale.sale_date) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(sale.sale_date)) {
    return (
      Number.isFinite(Date.parse(sale.sale_date)) &&
      sale.sale_date >= localToday(now, saleTimeZone(sale))
    );
  }
  return Number.isFinite(Date.parse(sale.sale_date)) && Date.parse(sale.sale_date) > now.getTime();
}
