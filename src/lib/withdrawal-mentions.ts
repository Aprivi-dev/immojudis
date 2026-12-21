import { WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";

/*
 * Renvois vers la fonction « Renoncer au contrat ici » qui valent aussi pour un achat à l'unité : le
 * récapitulatif avant le paiement d'un achat (fiche de la vente) et la question « Puis-je être
 * remboursé ? » de /offres. Ils ne citent pas Mon compte, dont le bloc de rétractation ne s'affiche
 * qu'avec un abonnement. Une nouvelle rédaction ne change que la déclaration du texte concerné.
 */

export const SALE_PURCHASE_WITHDRAWAL_TEXT = `Pour exercer votre droit de rétractation tant qu’il s’applique, utilisez le lien « ${WITHDRAWAL_PAGE_LINK.label} », en bas de chaque page du site, après connexion.`;

/**
 * Réponse de /offres : le libellé du lien s'affiche, comme un lien vers la page, entre `beforeLink`
 * et `afterLink`. `salePurchase` suit quand l'achat à l'unité est ouvert : /offres ne parle pas d'un
 * achat fermé.
 */
export const OFFERS_WITHDRAWAL_TEXT = {
  beforeLink: "Pour l’exercer, utilisez le lien « ",
  afterLink: " », en bas de chaque page.",
  salePurchase:
    "Pour un achat à l’unité, l’article 6 des conditions générales précise quand ce droit ne s’applique plus.",
} as const;
