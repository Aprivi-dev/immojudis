import type { AuctionSale } from "./types";
import { addDays, calendarDaysBetween, isCalendarDay } from "@/lib/calendar-day";
import { saleScheduleEnd } from "./sale-window";
import { asRecordOrNull } from "@/lib/guards";
import { parisDateKey, parisMidnightUtc } from "@/lib/paris-time";

export type SaleCountdownTarget = {
  target: Date | null;
  kind: "window" | "day" | "instant" | "unknown";
  /** Jour de Paris de l'échéance quand son heure n'est pas connue. */
  dateOnly?: string;
  deadlineKnown?: boolean;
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
  const procedure = asRecordOrNull(sale.sale_procedure);
  const rawPayload = asRecordOrNull(sale.raw_payload);
  const end = saleScheduleEnd(sale, [
    procedure?.sale_window,
    procedure?.sale_session,
    rawPayload?.source_sale_schedule,
  ]);
  if (end) {
    // Un jour seul, ou minuit UTC (heure inconnue, comme dans `saleHearingTime`) : pas d'heure à compter.
    const endDate = new Date(end.at);
    return {
      target: isCalendarDay(end.at) ? nextParisMidnight(end.at) : endDate,
      kind: "window",
      dateOnly: endDate.getTime() % 86_400_000 ? undefined : parisDateKey(endDate),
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
    const dateOnly = parisDateKey(saleDate);
    return {
      target: nextParisMidnight(dateOnly),
      kind: "day",
      dateOnly,
      deadlineKnown: !options.precisionUnknown,
    };
  }

  return { target: saleDate, kind: "instant" };
}

/** Following Paris midnight, including DST transitions. */
export function nextParisMidnight(dateOnly: string): Date {
  return parisMidnightUtc(addDays(dateOnly, 1));
}

/**
 * Jours civils (Paris) de `now` au jour de l'échéance : le jour d'une date seule est `dateOnly` (sa
 * cible est le minuit qui suit) ; `null` sans cible lisible.
 */
export function saleDeadlineCalendarDays(resolved: SaleCountdownTarget, now: Date): number | null {
  if (!resolved.target || !Number.isFinite(resolved.target.getTime())) return null;
  return calendarDaysBetween(parisDateKey(now), resolved.dateOnly ?? parisDateKey(resolved.target));
}

/**
 * Ton de l'échéance, le même sur la fiche (`saleDeadline`), les cartes et le tableau
 * (`SaleCountdown`), avec les jetons des fondations (docs/design/fondations.md) : `danger` le jour
 * même, `warning` à sept jours ou moins, neutre au-delà. Pas de fausse urgence à trois semaines.
 */
export function saleDeadlineTone(days: number): "danger" | "warning" | "neutral" {
  return days === 0 ? "danger" : days <= 7 ? "warning" : "neutral";
}
