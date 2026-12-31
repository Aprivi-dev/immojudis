/**
 * Délai de rétractation (14 jours à compter de la conclusion du contrat), compté de façon prudente, à
 * l'heure de Paris. Module pur. Seule règle du délai : la page « Renoncer au contrat » (liste et contrôle
 * au dépôt), la garde de l'effacement d'un compte, l'écran de l'opérateur (Conformité) et l'exécution
 * d'une rétractation la lisent ici.
 *
 * Fin légale prudente : le jour de la conclusion (J0) n'est pas compté ; le dernier jour est J0 + 14 jours
 * civils, reporté au jour suivant tant qu'il tombe un samedi, un dimanche ou un jour férié de la liste
 * élargie ci-dessous ; le délai finit à minuit (heure de Paris) au début du jour qui suit le dernier jour.
 * Fin d'affichage (marge d'outre-mer) : le même calcul depuis le jour de la conclusion à
 * Wallis-et-Futuna, territoire français où le jour commence le plus tôt, plus 24 heures pour les
 * territoires où il finit le plus tard. Jamais avant la fin légale prudente plus 24 heures. La page
 * propose le contrat, et l'effacement du compte attend, jusqu'à elle. Ni l'une ni l'autre ne tranche le
 * droit : l'équipe décide à l'examen de chaque rétractation.
 */

import { addDays } from "@/lib/calendar-day";
import { easterOffsetDay, frenchPublicHolidays } from "@/lib/french-public-holidays";
import { localToday, parisDateKeyOrNull, parisMidnightUtc } from "@/lib/paris-time";

const WITHDRAWAL_PERIOD_DAYS = 14;
/** UTC+12 : son jour civil est celui de Paris, ou le suivant. */
const EASTERNMOST_TIME_ZONE = "Pacific/Wallis";
const DISPLAY_MARGIN_MS = 24 * 60 * 60 * 1_000;

/**
 * Jours d'abolition de l'esclavage d'outre-mer (Mayotte, Martinique, Guadeloupe, Saint-Martin, Guyane,
 * Saint-Barthélemy, La Réunion), en « MM-JJ ».
 */
const OVERSEAS_HOLIDAYS = ["04-27", "05-22", "05-27", "05-28", "06-10", "10-09", "12-20"];

/**
 * Liste volontairement large : un jour férié quelque part en France reporte la fin du délai pour tout le
 * monde. Jours fériés nationaux, Vendredi saint et 26 décembre (Alsace-Moselle), jours d'outre-mer.
 */
function extendedHolidays(year: number): Set<string> {
  return new Set([
    ...frenchPublicHolidays(year),
    easterOffsetDay(year, -2),
    `${year}-12-26`,
    ...OVERSEAS_HOLIDAYS.map((monthDay) => `${year}-${monthDay}`),
  ]);
}

function isNonWorkingDay(day: string): boolean {
  const [year, month, date] = day.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, date)).getUTCDay();
  return weekday === 0 || weekday === 6 || extendedHolidays(year).has(day);
}

/** Dernier jour du délai d'un contrat conclu le jour civil `conclusionDay`, reports compris. */
function lastDayFrom(conclusionDay: string): string {
  let day = addDays(conclusionDay, WITHDRAWAL_PERIOD_DAYS);
  while (isNonWorkingDay(day)) day = addDays(day, 1);
  return day;
}

/** Minuit (Paris) à la fin du jour `lastDay`. */
function endOfDay(lastDay: string): Date {
  return parisMidnightUtc(addDays(lastDay, 1));
}

/** Dernier jour du délai (« AAAA-MM-JJ », Paris), ou `null` si la conclusion est illisible. */
export function withdrawalLastDay(concludedAt: string | null): string | null {
  const conclusionDay = parisDateKeyOrNull(concludedAt);
  return conclusionDay && lastDayFrom(conclusionDay);
}

/** Fin légale prudente : minuit (Paris) au début du jour qui suit le dernier jour ; `null` sans date. */
export function withdrawalLegalEnd(concludedAt: string | null): Date | null {
  const lastDay = withdrawalLastDay(concludedAt);
  return lastDay ? endOfDay(lastDay) : null;
}

/** Fin d'affichage, marge d'outre-mer comprise ; `null` sans date. */
export function withdrawalDisplayEnd(concludedAt: string | null): Date | null {
  const concluded = concludedAt ? new Date(concludedAt) : null;
  if (!concluded || Number.isNaN(concluded.getTime())) return null;
  const lastDay = lastDayFrom(localToday(concluded, EASTERNMOST_TIME_ZONE));
  return new Date(endOfDay(lastDay).getTime() + DISPLAY_MARGIN_MS);
}

/**
 * Avant la fin d'affichage ? Le contrat est alors proposé sur la page « Renoncer au contrat » et retient
 * l'effacement du compte. Sans date de conclusion lisible, oui : jamais masqué faute de donnée.
 */
export function withinWithdrawalDisplay(concludedAt: string | null, now: Date): boolean {
  const end = withdrawalDisplayEnd(concludedAt);
  return end === null || now.getTime() < end.getTime();
}

/** Avant la fin légale prudente (sans la marge d'affichage) ? Sans date lisible : oui, par prudence. */
export function withinWithdrawalLegalPeriod(concludedAt: string | null, now: Date): boolean {
  const end = withdrawalLegalEnd(concludedAt);
  return end === null || now.getTime() < end.getTime();
}

/**
 * Moment où une rétractation a été envoyée, par rapport au délai de son contrat : avant la fin légale
 * prudente (`in_time`), ensuite mais avant la fin d'affichage (`within_margin`, la marge d'outre-mer : le
 * délai peut courir encore chez le client), ou après (`late`).
 * `null` : conclusion du contrat (ou date d'envoi) inconnue.
 */
export type WithdrawalTiming = "in_time" | "within_margin" | "late";

export function withdrawalTiming(
  concludedAt: string | null,
  sentAt: Date,
): WithdrawalTiming | null {
  if (!withdrawalLastDay(concludedAt) || Number.isNaN(sentAt.getTime())) return null;
  if (withinWithdrawalLegalPeriod(concludedAt, sentAt)) return "in_time";
  return withinWithdrawalDisplay(concludedAt, sentAt) ? "within_margin" : "late";
}

/**
 * Rétractation envoyée après le dernier jour du délai (marge d'outre-mer comprise) : son exécution
 * demande à l'opérateur une confirmation de plus, dans le panneau et à la route d'exécution.
 */
export function sentAfterLastDay(timing: WithdrawalTiming | null): boolean {
  return timing === "within_margin" || timing === "late";
}

/**
 * Recul de lecture des contrats candidats, en jours : plus long que l'écart entre une conclusion et sa fin
 * d'affichage (14 jours, plus les reports, plus la marge), ce que `withdrawal-period.test.ts` vérifie
 * jour par jour sur dix ans.
 */
export const WITHDRAWAL_LOOKBACK_DAYS = 31;
