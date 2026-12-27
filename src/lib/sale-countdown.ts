import type { AuctionSale } from "./types";
import { addDays, calendarDaysBetween, isCalendarDay } from "@/lib/calendar-day";
import { saleDateIsStale, saleScheduleEnd } from "./sale-window";
import { asRecordOrNull } from "@/lib/guards";
import { localDateKey, localMidnightUtc, localToday } from "@/lib/paris-time";
import { isDayOnly, saleTimeZone } from "@/lib/sale-timezone";

export type SaleCountdownTarget = {
  target: Date | null;
  kind: "window" | "day" | "instant" | "unknown";
  /** Jour civil de l'échéance quand son heure n'est pas connue. */
  dateOnly?: string;
  deadlineKnown?: boolean;
  /** Fuseau du lieu de la vente (`saleTimeZone`) ; absent à l'heure de Paris. */
  timeZone?: string;
};

const DATE_ONLY_PRECISIONS = new Set([
  "day",
  "date",
  "day_only",
  "date_only",
  "unknown_time",
  "time_unknown",
]);

/** Resolve the business deadline used by the countdown, in priority order. */
export function resolveSaleCountdownTarget(
  sale: AuctionSale,
  options: { precisionUnknown?: boolean } = {},
): SaleCountdownTarget | null {
  if (saleDateIsStale(sale)) return null;
  const procedure = asRecordOrNull(sale.sale_procedure);
  const rawPayload = asRecordOrNull(sale.raw_payload);
  const timeZone = saleTimeZone(sale);
  const zone = timeZone && { timeZone };
  const end = saleScheduleEnd(sale, [
    procedure?.sale_window,
    procedure?.sale_session,
    rawPayload?.source_sale_schedule,
  ]);
  if (end) {
    // Un jour sans heure (`isDayOnly`) : pas d'heure à compter.
    return {
      target: isCalendarDay(end.at) ? nextLocalMidnight(end.at, timeZone) : new Date(end.at),
      kind: "window",
      dateOnly: isDayOnly(end.at) ? localDateKey(end.at, timeZone) : undefined,
      ...zone,
    };
  }

  if (!sale.sale_date) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(sale.sale_date) && !isCalendarDay(sale.sale_date)) return null;
  const rawPrecision = rawPayload?.date_precision ?? rawPayload?.sale_date_precision;
  const rawDate = typeof rawPayload?.sale_date === "string" ? rawPayload.sale_date.trim() : "";
  const saleDate = new Date(sale.sale_date);
  if (!Number.isFinite(saleDate.getTime())) return null;
  const isDayPrecision =
    options.precisionUnknown ||
    (typeof rawPrecision === "string" &&
      DATE_ONLY_PRECISIONS.has(rawPrecision.trim().toLowerCase())) ||
    (rawDate !== "" && !/[0-9]{1,2}\s*([hH]|:[0-9]{2})/.test(rawDate)) ||
    /^\d{4}-\d{2}-\d{2}$/.test(sale.sale_date);

  if (isDayPrecision) {
    const dateOnly = localDateKey(saleDate, timeZone);
    return {
      target: nextLocalMidnight(dateOnly, timeZone),
      kind: "day",
      dateOnly,
      deadlineKnown: !options.precisionUnknown,
      ...zone,
    };
  }

  return { target: saleDate, kind: "instant", ...zone };
}

/** Following midnight where the sale takes place (Paris without a zone), including DST transitions. */
export function nextLocalMidnight(dateOnly: string, timeZone?: string): Date {
  return localMidnightUtc(addDays(dateOnly, 1), timeZone);
}

/**
 * Jours civils (sur le lieu de la vente) de `now` au jour de l'échéance : le jour d'une date seule est `dateOnly` (sa
 * cible est le minuit qui suit) ; `null` sans cible lisible. Sans `dateOnly`, une clôture a une vraie heure,
 * même à minuit UTC (20 h la veille en Martinique) : son jour est celui de l'instant sur place.
 */
export function saleDeadlineCalendarDays(resolved: SaleCountdownTarget, now: Date): number | null {
  if (!resolved.target || !Number.isFinite(resolved.target.getTime())) return null;
  const { target, kind, dateOnly, timeZone } = resolved;
  const dayOf = kind === "window" ? localToday : localDateKey;
  return calendarDaysBetween(localToday(now, timeZone), dateOnly ?? dayOf(target, timeZone));
}

/**
 * Ton de l'échéance, le même sur la fiche (`saleDeadline`), les cartes et le tableau
 * (`SaleCountdown`), avec les jetons des fondations (docs/design/fondations.md) : `danger` le jour
 * même, `warning` à sept jours ou moins, neutre au-delà. Pas de fausse urgence à trois semaines.
 */
export function saleDeadlineTone(days: number): "danger" | "warning" | "neutral" {
  return days === 0 ? "danger" : days <= 7 ? "warning" : "neutral";
}
