import type { PlanCode } from "./plans";

/**
 * Chiffres des offres (favoris, alertes, déblocages…), à part de `plans.ts` : les textes affichés
 * dans le navigateur (accueil, /offres, catalogue, favoris, connexion) n'ont besoin que d'eux, et
 * importer `plans.ts` y recopiait aussi la matrice des droits et les règles d'abonnement.
 * `plans.ts` les ré-exporte : le serveur et les tests continuent de les lire là.
 */
export type PlanLimits = {
  propertyReportsPerMonth: number | null;
  pdfExportsPerMonth: number | null;
  savedReports: number | null;
  reportEditing: "limited" | "full";
  /** Favoris du compte gratuit : égal à `app_private.free_favorite_limit()` en base (un test les compare). */
  favoriteSales: number | null;
  /**
   * Ventes qu'un compte peut débloquer en tout, sans remise à zéro (un déblocage rendu, vente
   * retirée avant d'avoir lieu, redevient disponible). Source unique du chiffre : les textes
   * (offres, CGV, fiche) et la base de données (`app_private.free_sale_unlock_limit()`) le
   * reprennent, un test les compare. `null` : pas de déblocage à faire (accès complet).
   */
  saleUnlocks: number | null;
  watchedZones: number | null;
  saleAnalysisSets: number | null;
  saleAnalysisItems: number | null;
  apiKeys: number | null;
  workspaceCollaborators: number | null;
};

export const PLAN_LIMITS: Record<PlanCode, PlanLimits> = {
  decouverte: {
    propertyReportsPerMonth: 0,
    pdfExportsPerMonth: 0,
    savedReports: 0,
    reportEditing: "limited",
    favoriteSales: 10,
    saleUnlocks: 1,
    watchedZones: 1,
    saleAnalysisSets: 1,
    saleAnalysisItems: 3,
    apiKeys: 0,
    workspaceCollaborators: 0,
  },
  analyse: {
    propertyReportsPerMonth: null,
    pdfExportsPerMonth: null,
    savedReports: null,
    reportEditing: "full",
    favoriteSales: null,
    saleUnlocks: null,
    watchedZones: 25,
    saleAnalysisSets: 20,
    saleAnalysisItems: 12,
    // Plus de clés d'API ni de collaborateurs dans l'offre (n° 97). Les plafonds de la base
    // (2 clés actives, 25 collaborateurs par dossier : `app_private.enforce_finite_resource_quota`)
    // restent ceux de l'administration.
    apiKeys: 0,
    workspaceCollaborators: 0,
  },
};
