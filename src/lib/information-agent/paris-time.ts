/**
 * Calendrier d'envoi du pilote automatique à l'heure de Paris (plage d'envoi, hors jours fériés de
 * `french-public-holidays.ts`), module pur (aucun accès réseau ni base).
 */
import { frenchPublicHolidays } from "@/lib/french-public-holidays";
import { PARIS_TIME_ZONE } from "@/lib/paris-time";

type ParisParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 1 = lundi … 7 = dimanche. */
  weekday: number;
};

// Heure et minute à Paris : seul le pilote en a besoin, le module commun ne donne que le jour civil.
const PARIS_WALL_CLOCK = new Intl.DateTimeFormat("en-CA", {
  timeZone: PARIS_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** Date et heure civiles à Paris (heure d'été et changement d'heure compris). */
function parisParts(now: Date): ParisParts {
  const values: Record<string, number> = {};
  for (const part of PARIS_WALL_CLOCK.formatToParts(now)) values[part.type] = Number(part.value);
  const { year, month, day, hour, minute } = values;
  return {
    year,
    month,
    day,
    hour,
    minute,
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7,
  };
}

function isFrenchPublicHoliday(parts: Pick<ParisParts, "year" | "month" | "day">): boolean {
  const key = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  return frenchPublicHolidays(parts.year).has(key);
}

/**
 * Plage d'envoi du pilote : lundi au vendredi hors jours fériés, 9 h 30 à 11 h 30 et 14 h à 16 h 30
 * (Europe/Paris). La borne de fin est exclue.
 */
export function isWithinAutopilotSendWindow(now: Date): boolean {
  const parts = parisParts(now);
  if (parts.weekday > 5 || isFrenchPublicHoliday(parts)) return false;
  const minutes = parts.hour * 60 + parts.minute;
  return (
    (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) ||
    (minutes >= 14 * 60 && minutes < 16 * 60 + 30)
  );
}
