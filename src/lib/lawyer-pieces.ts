/**
 * Pièces transmises par l'avocat poursuivant sur la fiche des abonnés : les pièces mentionnées sans fichier
 * (`lawyer_pieces`) et les pages des valeurs que l'avocat y a transmises, ajoutées aux mentions « relevée dans »
 * (`document_fact_sources`, même règle d'affichage que la lecture automatique des pièces). La lecture est dans
 * `lawyer-pieces-read.ts`, chargé à la demande : ce module reste léger dans le JavaScript initial de la fiche.
 */

import type { AcceptedReplyFacts, DocumentFactSource, LawyerPiece } from "@/lib/types";

export type LawyerPieces = {
  pieces: LawyerPiece[];
  facts: DocumentFactSource[];
  /** Visite et DPE reçus par e-mail et acceptés par une personne. */
  accepted: AcceptedReplyFacts;
};

/** La vente avec ses pièces et leurs pages, inchangée (même objet) quand il n'y en a pas. */
export function withLawyerPieces<T extends { document_fact_sources?: DocumentFactSource[] }>(
  sale: T,
  lawyer: LawyerPieces | null | undefined,
): T {
  if (!lawyer) return sale;
  const { visit, energy } = lawyer.accepted;
  if (!lawyer.pieces.length && !lawyer.facts.length && !visit && !energy) return sale;
  return {
    ...sale,
    lawyer_pieces: lawyer.pieces,
    accepted_reply_facts: lawyer.accepted,
    document_fact_sources: [...(sale.document_fact_sources ?? []), ...lawyer.facts],
  };
}
