import { formatDate } from "@/lib/format/dates";
import { isPastLocalDay } from "@/lib/paris-time";

export const POSTPONED_SALE_LABEL = "Vente reportée · nouvelle date à confirmer";

/**
 * Jour de la nouvelle date d'une vente reportée (« 12 mars 2027 »), au fuseau du lieu ; `null` si elle
 * n'est pas connue ou si ce jour est passé : l'écran dit alors la date à confirmer. `newDate` est
 * `postponed_new_date`, jamais `sale_date` seule, qui peut être l'ancienne audience.
 */
export function postponedNewDay(
  newDate: string | null | undefined,
  timeZone: string | undefined,
  now?: Date,
): string | null {
  return isPastLocalDay(newDate, timeZone, now) ? null : formatDate(newDate, null, timeZone);
}

/** Le libellé d'une vente reportée. */
export function postponedSaleLabel(
  newDate: string | null | undefined,
  timeZone: string | undefined,
  now?: Date,
): string {
  const day = postponedNewDay(newDate, timeZone, now);
  return day ? `Vente reportée au ${day}` : POSTPONED_SALE_LABEL;
}
