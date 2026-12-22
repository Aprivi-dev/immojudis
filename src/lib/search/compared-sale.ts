import { getSaleById, getSalePreviewById } from "@/lib/queries";
import { fetchSaleAiReviewProjections } from "@/lib/client-api/sale-analysis";
import type { SaleToCompare } from "@/lib/search/sale-comparison";
import { saleForSearchReview } from "@/lib/search/reviewed-sale";

/**
 * La vente demandée par `/sales?comparer=<id>` (bouton « Comparer » d'une fiche), pour l'ajouter à
 * la comparaison. Un compte la lit avec ses droits (vue réduite de l'offre Découverte comprise) ; un
 * visiteur, ou un compte pour qui elle n'est pas lisible, en reçoit les faits publics de la carte.
 * La comparaison ne garde de toute façon que ces faits (`toComparedSale`). Pour l'offre Analyse, la
 * vente passe par la relecture, comme sur sa carte : une valeur retenue n'entre pas dans la comparaison.
 *
 * Chargé à la demande par `SearchPage`, seulement quand l'adresse porte ce paramètre.
 */
export async function fetchComparedSale(
  id: string,
  { signedIn, discovery }: { signedIn: boolean; discovery: boolean },
): Promise<SaleToCompare | null> {
  if (signedIn) {
    const [sale, review] = await Promise.all([
      getSaleById(id, { discovery }),
      discovery ? null : fetchSaleAiReviewProjections(id).catch(() => undefined),
    ]);
    if (sale) {
      const status = review === null ? "disabled" : review ? "ready" : "error";
      return saleForSearchReview(sale, review?.projections, status);
    }
  }
  return getSalePreviewById(id);
}
