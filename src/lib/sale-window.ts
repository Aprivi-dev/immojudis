import { summaryDueDate } from "@/lib/format";
import {
  isPastLocalDay,
  localDateKey,
  localDateKeyOrNull,
  localMidnightUtc,
  localToday,
} from "@/lib/paris-time";
import { isPastClosing, postponedDue } from "@/lib/postponed-sale";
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

export type DatedSale = Pick<AuctionSale, "sale_date" | "sale_procedure"> & {
  sale_venue_type?: string | null;
} & Partial<Pick<AuctionSale, "status" | "postponed_new_date">>;

/**
 * La date enregistrée n'est plus celle de la vente : annulée, ou reportée sans nouvelle date connue et
 * à venir (`postponedDue`). Ni échéance ni compte à rebours ne se calculent sur une date périmée.
 */
export function saleDateIsStale(sale: DatedSale, now?: Date): boolean {
  const { status } = sale;
  if (status === "cancelled" || status === "canceled") return true;
  return status === "postponed" && !postponedSaleDue(sale, now);
}

/** `postponedDue` d'une vente : son calendrier et son fuseau. */
export function postponedSaleDue(sale: DatedSale, now?: Date) {
  return postponedDue(
    {
      postponedNewDate: sale.postponed_new_date,
      closesAt: saleClosesAt(sale),
      timeZone: saleTimeZone(sale),
    },
    now,
  );
}

/** « 12 mars 2027 » ou « clôture le 20 mars 2027 », après « Nouvelle date : » ; `null` : à confirmer. */
export function postponedSaleDay(sale: DatedSale, now?: Date): string | null {
  const due = postponedSaleDue(sale, now);
  return due && (due.closing ? `clôture le ${due.day}` : due.day);
}

/**
 * Fin de la vente d'après ses calendriers, du plus sûr au moins sûr : le premier lisible qui s'applique.
 * Sur un seul jour du lieu, sa fin ; sur plusieurs jours, sa clôture (`closing`), sauf au tribunal, où ces
 * jours ne sont pas une période d'offres (audience qui passe minuit). Un calendrier dont `sale_date` n'est
 * ni l'ouverture ni la clôture est écarté : la source a donné une date propre (séance, vente déplacée ou
 * reportée), que la vente garde.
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
    const saleDay = localDateKeyOrNull(sale.sale_date, timeZone);
    const oneDay = opening === closing;
    if (!oneDay && sale.sale_venue_type === "tribunal") continue;
    // Le jour brut pour l'ouverture ; pour la clôture, aussi le jour qu'un 0 h 00 achève.
    const known = !saleDay || saleDay === opening || saleDay === closing;
    if (!known && ![closing, at].includes(saleEndDate(sale.sale_date as string, timeZone)))
      continue;
    return { at, closing: !oneDay };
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

/** Le calendrier de la vente (offres, sinon séance) que `saleScheduleEnd` n'écarte pas ; `null` : `sale_date`. */
export function saleAppliedSchedule(
  sale: DatedSale,
): { opens_at: string; closes_at: string } | null {
  return (
    [saleWindow(sale), saleSession(sale)].find(
      (schedule) => schedule && saleScheduleEnd(sale, [schedule]),
    ) ?? null
  );
}

/**
 * Ce créneau d'un seul jour, ou d'une vente reportée, n'est plus celui de la vente : aucun écran ne le
 * montre. Des offres de plusieurs jours avant une séance propre restent, elles, dans les rendez-vous.
 */
export function isDroppedSlot(
  sale: DatedSale,
  schedule: { opens_at: string; closes_at: string },
): boolean {
  if (saleScheduleEnd(sale, [schedule])) return false;
  const timeZone = saleTimeZone(sale);
  const closing = localDateKey(saleEndDate(schedule.closes_at, timeZone), timeZone);
  return sale.status === "postponed" || localDateKey(schedule.opens_at, timeZone) === closing;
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

export function saleDueDate(sale: DatedSale, now?: Date): SaleDueDate {
  const stale = saleDateIsStale(sale, now);
  return summaryDueDate({
    saleDate: stale ? null : sale.sale_date,
    closesAt: stale ? null : saleClosesAt(sale),
    timeZone: saleTimeZone(sale),
  });
}

/** L'échéance est passée : une clôture à son heure (`isPastClosing`), un jour de vente au minuit qui suit. */
export function isPastDueDate(
  { date, closing, timeZone }: SaleDueDate,
  now: Date = new Date(),
): boolean {
  return (closing ? isPastClosing : isPastLocalDay)(date, timeZone, now);
}

/** Eligibility for the active-offer comparison, independent of similarity. */
export function isActiveComparableSale(sale: AuctionSale, now = new Date()): boolean {
  if (
    ["cancelled", "canceled", "postponed", "withdrawn", "past", "adjudicated", "sold"].includes(
      (sale.status ?? "").toLowerCase(),
    )
  )
    return false;
  const schedule = saleAppliedSchedule(sale);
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
