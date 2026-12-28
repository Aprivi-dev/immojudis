import { formatDate } from "@/lib/format/dates";
import { isPastLocalDay, localDateKey } from "@/lib/paris-time";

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

/** Une clôture est passée à son heure ; sans heure, comme un jour de vente, au minuit qui suit. */
export function isPastClosing(
  closesAt: string | null | undefined,
  timeZone: string | undefined,
  now: Date = new Date(),
): boolean {
  return closesAt?.includes("T")
    ? Date.parse(closesAt) <= now.getTime()
    : isPastLocalDay(closesAt, timeZone, now);
}

/**
 * Échéance d'une vente reportée ; `null` : la date est à confirmer. Ouverte aux offres plusieurs jours
 * (`closesAt`, `saleClosesAt`), la nouvelle date vaut jusqu'à la clôture, et c'est la clôture qui
 * s'affiche, même quand la nouvelle date est ce jour-là. Une clôture d'un jour d'avant la nouvelle date est
 * celle de l'ancien calendrier : elle ne compte pas.
 */
export function postponedDue(
  {
    postponedNewDate: newDate,
    closesAt,
    timeZone,
  }: {
    postponedNewDate?: string | null;
    closesAt?: string | null;
    timeZone?: string;
  },
  now?: Date,
): { day: string; closing: boolean } | null {
  const newTime = Date.parse(newDate ?? "");
  if (closesAt && Number.isFinite(newTime)) {
    // Sans heure, la clôture est à minuit : une nouvelle date à ce minuit est du jour qui s'achève.
    const newInstant = new Date(closesAt.includes("T") ? newTime : newTime - 1);
    if (localDateKey(closesAt, timeZone) >= localDateKey(newInstant, timeZone)) {
      if (!isPastClosing(closesAt, timeZone, now))
        return { day: formatDate(closesAt, "", timeZone), closing: true };
      // Offres closes avant une séance du même jour : la nouvelle date, celle de la séance, vaut encore.
      if (newInstant.getTime() <= Date.parse(closesAt)) return null;
    }
  }
  const day = postponedNewDay(newDate, timeZone, now);
  return day ? { day, closing: false } : null;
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
