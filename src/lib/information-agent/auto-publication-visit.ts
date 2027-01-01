import { cleanVisitText } from "@/lib/listing-data-cleanup";
import { localDateKeyOrNull, localToday } from "@/lib/paris-time";
import { readTimeZone } from "@/lib/sale-timezone";
import { parseVisitSlot, wallTimeToInstant, type VisitSlot } from "@/lib/visit-slots";

/**
 * Conditions propres à une date de visite avant sa publication sans relecture. MODULE PUR. Mêmes conditions que
 * `app_private.information_agent_auto_publication_visit_blocks` ; la comparaison avec les visites de l'annonce n'est faite
 * qu'ici, leur texte libre étant lu par `parseVisitSlot`.
 */
export type AutoPublicationVisitContext = {
  now: Date;
  /** Le message envoyé annonçait que les dates de visite peuvent être reprises sans relecture. */
  announced: boolean;
  saleDate: string | null;
  saleTimeZone: unknown;
  /**
   * `auction_sales.visit_dates` : la fiche les garde à côté des dates de la réponse. Une date à venir que la réponse ne
   * reprend pas est peut-être remplacée par elle : relecture.
   */
  listedVisits: unknown;
  /** Visites de réponses déjà acceptées pour la vente. */
  acceptedVisits: ReadonlyArray<{
    /** `null` : un texte validé par une personne, sans créneau lu. */
    slots: readonly string[] | null;
    /** La fiche l'affiche encore (`information_agent_reply_facts_display`) : un message plus récent peut l'en retirer. */
    displayed: boolean;
  }>;
};

type VisitReason =
  | "publication_not_announced"
  | "visit_out_of_window"
  | "visit_conflict"
  | "field_not_empty";

/** Début d'un créneau enregistré, à l'heure du lieu de la vente. */
function startOf(slot: string, timeZone?: string): number {
  const [year, month, day, hour, minute] = slot.slice(0, 16).split(/\D/).map(Number);
  return wallTimeToInstant(year!, month!, day!, hour!, minute!, timeZone).getTime();
}

/** La réponse reprend-elle cette visite de l'annonce ? Un jour sans heure est repris par tout créneau de ce jour. */
function repeats(slot: string, listed: VisitSlot, timeZone?: string): boolean {
  return listed.kind === "day"
    ? slot.slice(0, 10) === listed.isoDay
    : startOf(slot, timeZone) === listed.at.getTime();
}

function isPast(listed: VisitSlot, now: Date, timeZone?: string): boolean {
  return listed.kind === "day"
    ? listed.isoDay < localToday(now, timeZone)
    : listed.at.getTime() <= now.getTime();
}

/** Texte validé par une personne, ou autre heure un même jour ; une visite retirée de la fiche compte encore ici. */
function contradicts(slots: readonly string[], accepted: readonly string[] | null): boolean {
  return (
    accepted === null ||
    accepted.some((old) =>
      slots.some((slot) => slot.slice(0, 10) === old.slice(0, 10) && slot !== old),
    )
  );
}

/** Toutes les dates ou aucune : un seul créneau refusé refuse la visite. */
export function visitReasons(
  slots: readonly string[],
  context: AutoPublicationVisitContext,
): VisitReason[] {
  const reasons: VisitReason[] = [];
  const timeZone = readTimeZone(context.saleTimeZone);
  const hearingDay = localDateKeyOrNull(context.saleDate, timeZone);
  if (!context.announced) reasons.push("publication_not_announced");
  if (
    hearingDay === null ||
    slots.some(
      (slot) => startOf(slot, timeZone) <= context.now.getTime() || slot.slice(0, 10) >= hearingDay,
    )
  ) {
    reasons.push("visit_out_of_window");
  }
  const listed = (
    Array.isArray(context.listedVisits) ? context.listedVisits : [context.listedVisits]
  )
    .map(cleanVisitText)
    .filter((text): text is string => text !== null)
    .map((text) => parseVisitSlot(text, timeZone));
  // Un texte de l'annonce que personne ne peut dater contredit peut-être la réponse.
  const contradictsListing = listed.some(
    (visit) =>
      !visit ||
      (!isPast(visit, context.now, timeZone) &&
        !slots.some((slot) => repeats(slot, visit, timeZone))),
  );
  const isShown = (slot: string) =>
    context.acceptedVisits.some((visit) => visit.displayed && visit.slots?.includes(slot)) ||
    listed.some((visit) => visit?.kind === "instant" && repeats(slot, visit, timeZone));
  if (
    contradictsListing ||
    context.acceptedVisits.some((visit) => contradicts(slots, visit.slots))
  ) {
    reasons.push("visit_conflict");
  } else if (slots.every(isShown)) reasons.push("field_not_empty");
  return reasons;
}
