/**
 * Fenêtre de surenchère d'une vente judiciaire dont l'audience est passée (point 70).
 *
 * Ici vivent le jour de l'audience (`hearingDayOf`), le délai de dix jours et la date qui en découle,
 * comme `surenchere.ts` pour le montant. Les textes qui accompagnent cette date (page des ventes
 * suivies, email de résultat, échéancier, fiche) sont dans `sale-deadlines.ts`.
 *
 * La date est INDICATIVE : dix jours calendaires après le jour de l'audience connu d'Immojudis (jour
 * civil à Paris), qui peut avoir changé. Elle ne tient PAS compte du report éventuel au premier jour
 * ouvrable suivant (samedi, dimanche, jour férié ou chômé) : ce calcul n'est pas implémenté, et les
 * textes le disent. Ils ne présentent jamais cette date comme une échéance ferme (ni « fenêtre
 * échue », ni nombre de jours restants, ni « dernier jour ») et renvoient à un avocat, de
 * préférence du barreau du tribunal, dont le choix reste libre.
 */

import { addDays, isCalendarDay } from "@/lib/calendar-day";
import { parisDateKey, parisDateKeyOrNull } from "@/lib/paris-time";

/**
 * Délai de la surenchère du dixième après l'adjudication en vente judiciaire
 * (R. 322-50 et R. 322-51 du CPCE ; délai : R. 322-51).
 */
export const SURENCHERE_WINDOW_DAYS = 10;

/**
 * Fin indicative du délai de surenchère (AAAA-MM-JJ) : dix jours suivant le jour de l'audience, qui
 * ne compte pas. Seul calcul de cette date ; `adjudicationDeadlineDays` (`sale-deadlines.ts`) le
 * reprend pour l'échéancier et le calendrier de libération.
 */
export function surenchereEndDay(hearingDay: string): string {
  return addDays(hearingDay, SURENCHERE_WINDOW_DAYS);
}

/**
 * Jour civil à Paris de l'audience (AAAA-MM-JJ), ou `null` quand la date ne se lit pas ou ne donne
 * pas un jour du calendrier à quatre chiffres (« 0099-06-01 », « +012026-06-01 ») : aucune échéance
 * n'est alors calculée.
 */
export function hearingDayOf(saleDate: string | null | undefined): string | null {
  const day = parisDateKeyOrNull(saleDate);
  return day && isCalendarDay(day) ? day : null;
}

export type SurenchereWindow =
  /** Vente qui n'est pas judiciaire (notaire, État, en ligne) ou de type inconnu : aucune fenêtre calculée. */
  | { kind: "not_applicable" }
  /** Vente judiciaire sans date d'audience exploitable : rien à calculer. */
  | { kind: "no_date" }
  | {
      kind: "window";
      /** Jour de l'audience à Paris (AAAA-MM-JJ). */
      hearingDay: string;
      /** Date indicative, sans report éventuel (AAAA-MM-JJ). */
      deadline: string;
      /** Vrai quand le résultat « adjugé » est connu ; faux : la fenêtre n'existe que si le bien a été adjugé. */
      adjudicationConfirmed: boolean;
      /** Vrai quand le jour courant (Paris) est après la date indicative. */
      expired: boolean;
    };

export function surenchereWindow({
  saleDate,
  venueType,
  adjudicationConfirmed,
  now = new Date(),
}: {
  saleDate: string | null | undefined;
  venueType: string | null | undefined;
  adjudicationConfirmed: boolean;
  now?: Date;
}): SurenchereWindow {
  if (venueType !== "tribunal") return { kind: "not_applicable" };
  const hearingDay = hearingDayOf(saleDate);
  if (!hearingDay) return { kind: "no_date" };

  const deadline = surenchereEndDay(hearingDay);
  const expired = parisDateKey(now) > deadline;
  return { kind: "window", hearingDay, deadline, adjudicationConfirmed, expired };
}
