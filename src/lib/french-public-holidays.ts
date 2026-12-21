/**
 * Jours fériés nationaux français, en jours civils « AAAA-MM-JJ ». Module pur, partagé par le calendrier
 * d'envoi du pilote automatique (`information-agent/paris-time.ts`) et le délai de rétractation
 * (`withdrawal-period.ts`) : une seule liste pour les deux.
 */

/** Dimanche de Pâques (algorithme de Meeus/Jones/Butcher), en jour civil. */
export function easterSunday(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

/** Le jour civil `days` jours après le dimanche de Pâques de `year` (négatif : avant). */
export function easterOffsetDay(year: number, days: number): string {
  const easter = easterSunday(year);
  return new Date(Date.UTC(year, easter.month - 1, easter.day + days)).toISOString().slice(0, 10);
}

/** Jours fériés français (8 fixes + lundi de Pâques, Ascension, lundi de Pentecôte), en `YYYY-MM-DD`. */
export function frenchPublicHolidays(year: number): Set<string> {
  const fixed = ["01-01", "05-01", "05-08", "07-14", "08-15", "11-01", "11-11", "12-25"].map(
    (monthDay) => `${year}-${monthDay}`,
  );
  return new Set([
    ...fixed,
    easterOffsetDay(year, 1),
    easterOffsetDay(year, 39),
    easterOffsetDay(year, 50),
  ]);
}
