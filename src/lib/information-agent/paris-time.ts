/**
 * Calendrier d'envoi du pilote automatique à l'heure de Paris (plage d'envoi, hors jours fériés de
 * `french-public-holidays.ts`), module pur (aucun accès réseau ni base).
 */
import { frenchPublicHolidays } from "@/lib/french-public-holidays";
import { addDays } from "@/lib/calendar-day";
import { PARIS_TIME_ZONE, parisDateKey, parisMidnightUtc } from "@/lib/paris-time";

// Heure et minute à Paris : seul le pilote en a besoin, le module commun ne donne que le jour civil.
const PARIS_WALL_CLOCK = new Intl.DateTimeFormat("en-CA", {
  timeZone: PARIS_TIME_ZONE,
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
});

/** Minutes écoulées depuis minuit à l'horloge de Paris (heure d'été et changement d'heure compris). */
function parisMinutes(now: Date): number {
  const values: Record<string, number> = {};
  for (const part of PARIS_WALL_CLOCK.formatToParts(now)) values[part.type] = Number(part.value);
  return values.hour * 60 + values.minute;
}

/** Du lundi au vendredi, hors jours fériés (`day` : AAAA-MM-JJ). */
function isWorkingDay(day: string): boolean {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday >= 1 && weekday <= 5 && !frenchPublicHolidays(Number(day.slice(0, 4))).has(day);
}

/** Premier jour ouvré après `day` (AAAA-MM-JJ), ce jour exclu. */
export function nextWorkingDay(day: string): string {
  let next = addDays(day, 1);
  while (!isWorkingDay(next)) next = addDays(next, 1);
  return next;
}

const MORNING_OPENING_MINUTES = 9 * 60 + 30;

/** Ouverture de la plage d'envoi, le premier jour ouvré après celui de `now`. Paris ne change d'heure qu'un dimanche. */
export function nextWorkingDayOpening(now: Date): Date {
  const midnight = parisMidnightUtc(nextWorkingDay(parisDateKey(now)));
  return new Date(midnight.getTime() + MORNING_OPENING_MINUTES * 60_000);
}

/**
 * Plage d'envoi du pilote : lundi au vendredi hors jours fériés, 9 h 30 à 11 h 30 et 14 h à 16 h 30
 * (Europe/Paris). La borne de fin est exclue.
 */
export function isWithinAutopilotSendWindow(now: Date): boolean {
  if (!isWorkingDay(parisDateKey(now))) return false;
  const minutes = parisMinutes(now);
  return (
    (minutes >= MORNING_OPENING_MINUTES && minutes < 11 * 60 + 30) ||
    (minutes >= 14 * 60 && minutes < 16 * 60 + 30)
  );
}
