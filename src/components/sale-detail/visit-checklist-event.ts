import { trackProductEvent } from "@/lib/product-events";

/**
 * Mesure de « Ma liste pour la visite » : `visit_checklist_opened` compte une ouverture par vente et
 * par chargement de page, au premier dépliage d'une rubrique par le lecteur (pas par « Imprimer la
 * liste ») ou au clic sur le lien de la ligne visite de « Préparer mon audience ». Revenir sur une
 * vente déjà comptée sans recharger la page ne compte pas de nouveau.
 */
const reportedSales = new Set<string>();

export function reportVisitChecklistOpened(saleId: string) {
  if (reportedSales.has(saleId)) return;
  reportedSales.add(saleId);
  trackProductEvent("visit_checklist_opened");
}

/** Réservé aux tests : oublie les ventes déjà comptées (un chargement de page neuf). */
export function resetVisitChecklistOpenedForTests() {
  reportedSales.clear();
}
