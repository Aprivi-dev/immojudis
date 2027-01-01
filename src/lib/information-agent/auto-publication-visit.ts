import { cleanVisitText } from "@/lib/listing-data-cleanup";
import { localDateKeyOrNull, parisDateKey } from "@/lib/paris-time";
import { readTimeZone } from "@/lib/sale-timezone";
import { parseVisitSlot, wallTimeToInstant } from "@/lib/visit-slots";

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
  /** `auction_sales.visit_dates` : jamais remplacées, une autre date s'y ajoute. */
  listedVisits: unknown;
  /** Visites de réponses déjà acceptées pour la vente ; `null` : un texte validé par une personne, sans créneau lu. */
  acceptedVisits: ReadonlyArray<readonly string[] | null>;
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

type Comparison = "same" | "conflict" | "other";

/** Un texte de l'annonce que personne ne peut dater contredit peut-être la réponse. */
function compareWithListing(slot: string, text: string): Comparison {
  const listed = parseVisitSlot(text);
  if (!listed) return "conflict";
  if (listed.kind === "day") return "other";
  if (listed.at.getTime() === startOf(slot)) return "same";
  return parisDateKey(listed.at) === slot.slice(0, 10) ? "conflict" : "other";
}

function compareWithAccepted(slot: string, accepted: readonly string[] | null): Comparison {
  if (!accepted) return "conflict";
  if (accepted.includes(slot)) return "same";
  return accepted.some((other) => other.slice(0, 10) === slot.slice(0, 10)) ? "conflict" : "other";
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
    .filter((text): text is string => text !== null);
  const comparisons = slots.map((slot) => [
    ...listed.map((text) => compareWithListing(slot, text)),
    ...context.acceptedVisits.map((accepted) => compareWithAccepted(slot, accepted)),
  ]);
  if (comparisons.some((results) => results.includes("conflict"))) reasons.push("visit_conflict");
  else if (comparisons.every((results) => results.includes("same")))
    reasons.push("field_not_empty");
  return reasons;
}
