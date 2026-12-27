import type { PlanLimits } from "./plan-limits";

// Les chiffres des offres vivent dans `plan-limits.ts` (module léger pour le navigateur).
export { PLAN_LIMITS, type PlanLimits } from "./plan-limits";

export type PlanCode = "decouverte" | "analyse";

export type PlanStatus = "trialing" | "active" | "past_due" | "paused" | "cancelled" | "expired";

export type FeatureKey =
  | "sales.filters"
  | "sales.statistics"
  | "sales.favorites"
  | "sales.csvExport"
  | "sales.multiPropertyAnalysis"
  | "alerts.advanced"
  | "alerts.realtimeChanges"
  | "alerts.watchedZones"
  | "dpe.latest"
  | "dpe.filters"
  | "dpe.map"
  | "market.demographics"
  | "market.priceDistribution"
  | "property.valueEstimate"
  | "property.bidCeiling"
  | "property.advancedBidScenarios"
  | "property.cadastralAnalysis"
  | "property.nearbyServices"
  | "property.savedReports"
  | "property.pdfExport"
  | "property.urbanPlanning"
  | "property.streetFacade"
  | "property.weatherHistory"
  | "property.saleHistory"
  | "property.soldComparables"
  | "property.activeComparables"
  | "property.neighborhoodAnalysis"
  | "property.outcomeGraph"
  | "property.documentReading"
  | "data.onDemandRefresh"
  | "lawyers.directory"
  | "lawyers.referrals"
  | "workspace.audienceTracking"
  | "workspace.collaboration"
  | "workspace.visitChecks";

export type FeatureAccess = "included" | "limited" | "locked";

export type PlanFeatureMatrix = Record<FeatureKey, FeatureAccess>;

export const PLAN_LABELS: Record<PlanCode, string> = {
  decouverte: "Découverte",
  analyse: "Analyse",
};

export const PLAN_FEATURES: Record<PlanCode, PlanFeatureMatrix> = {
  decouverte: {
    "sales.filters": "included",
    "sales.statistics": "locked",
    "sales.favorites": "limited",
    "sales.csvExport": "locked",
    "sales.multiPropertyAnalysis": "limited",
    "alerts.advanced": "limited",
    "alerts.realtimeChanges": "locked",
    "alerts.watchedZones": "limited",
    "dpe.latest": "locked",
    "dpe.filters": "locked",
    "dpe.map": "locked",
    "market.demographics": "locked",
    "market.priceDistribution": "locked",
    "property.valueEstimate": "locked",
    "property.bidCeiling": "locked",
    "property.advancedBidScenarios": "locked",
    "property.cadastralAnalysis": "locked",
    "property.nearbyServices": "locked",
    "property.savedReports": "locked",
    "property.pdfExport": "locked",
    "property.urbanPlanning": "locked",
    "property.streetFacade": "locked",
    "property.weatherHistory": "included",
    "property.saleHistory": "locked",
    "property.soldComparables": "locked",
    "property.activeComparables": "locked",
    "property.neighborhoodAnalysis": "locked",
    "property.outcomeGraph": "locked",
    "property.documentReading": "locked",
    "data.onDemandRefresh": "locked",
    "lawyers.directory": "included",
    "lawyers.referrals": "locked",
    "workspace.audienceTracking": "locked",
    "workspace.collaboration": "locked",
    "workspace.visitChecks": "locked",
  },
  analyse: {
    "sales.filters": "included",
    "sales.statistics": "included",
    "sales.favorites": "included",
    "sales.csvExport": "included",
    "sales.multiPropertyAnalysis": "included",
    "alerts.advanced": "included",
    "alerts.realtimeChanges": "included",
    "alerts.watchedZones": "included",
    "dpe.latest": "included",
    "dpe.filters": "included",
    "dpe.map": "included",
    "market.demographics": "included",
    "market.priceDistribution": "included",
    "property.valueEstimate": "included",
    "property.bidCeiling": "included",
    "property.advancedBidScenarios": "included",
    "property.cadastralAnalysis": "included",
    "property.nearbyServices": "included",
    "property.savedReports": "included",
    "property.pdfExport": "included",
    "property.urbanPlanning": "included",
    "property.streetFacade": "included",
    "property.weatherHistory": "included",
    "property.saleHistory": "included",
    "property.soldComparables": "included",
    "property.activeComparables": "included",
    "property.neighborhoodAnalysis": "included",
    "property.outcomeGraph": "included",
    "property.documentReading": "included",
    "data.onDemandRefresh": "included",
    "lawyers.directory": "included",
    "lawyers.referrals": "included",
    "workspace.audienceTracking": "included",
    // Retiré de l'offre Analyse (n° 97) : aucun écran n'invite de collaborateur. L'administrateur
    // garde la fonction (`sale-workspace-collaboration.ts`).
    "workspace.collaboration": "locked",
    // Réponses « Vu » / « Pas pu voir » de « Ma liste pour la visite » (`visit-checks.ts`), enregistrées
    // sur le compte. Les lire et les effacer reste permis sans ce droit (`saveFavoriteDossier`).
    "workspace.visitChecks": "included",
  },
};

/**
 * Droits que le déblocage d'UNE vente ouvre à un compte Découverte, pour cette vente seulement :
 * toute l'offre Analyse de la fiche. Enchère plafond, historique de la vente, lecture des pièces,
 * statistiques du tribunal de la vente, estimation détaillée, comparables vendus et en vente,
 * urbanisme et cadastre (avec le dossier du terrain), services à proximité, quartier et façade,
 * prévision d'audience, rapport enregistré de cette vente et son export PDF, réponses
 * enregistrées de « Ma liste pour la visite » (CGU, art. 2 : « l'ensemble des éléments de l'offre
 * Analyse propres à cette vente »). Les pièces officielles sont ouvertes par la base (vue
 * `v_auction_sales_unlocked`) ; le reste passe par le serveur (`getSaleForDoor`), aucune table
 * d'enfants n'est ouverte au compte.
 *
 * Ne figurent pas ici, ils restent à l'abonnement : les autres ventes, l'explorateur DPE
 * (`dpe.latest`), les alertes avancées, l'export CSV, les favoris illimités, les statistiques des
 * autres tribunaux, la mise en relation avec un avocat. Le partage d'un rapport par lien reste aussi à
 * l'abonnement : il est contrôlé sur l'offre seule (`shareOwnerKeepsSavedReports`), jamais sur un
 * déblocage.
 */
export const SALE_UNLOCK_FEATURES = [
  "property.bidCeiling",
  "property.saleHistory",
  "property.documentReading",
  "property.advancedBidScenarios",
  "sales.statistics",
  "property.valueEstimate",
  "property.soldComparables",
  "property.activeComparables",
  "property.urbanPlanning",
  "property.cadastralAnalysis",
  "property.nearbyServices",
  "property.neighborhoodAnalysis",
  "property.streetFacade",
  "property.outcomeGraph",
  "property.savedReports",
  "property.pdfExport",
  "workspace.visitChecks",
] as const satisfies readonly FeatureKey[];

export type SaleUnlockFeature = (typeof SALE_UNLOCK_FEATURES)[number];

export function isSaleUnlockFeature(feature: FeatureKey): feature is SaleUnlockFeature {
  return (SALE_UNLOCK_FEATURES as readonly FeatureKey[]).includes(feature);
}

export function normalizePlanCode(value: unknown): PlanCode {
  if (value === "analyse" || value === "investisseur") return "analyse";
  return "decouverte";
}

function isActivePlanStatus(status: unknown): boolean {
  return status === "trialing" || status === "active";
}

/** A failed renewal keeps access this long after the end of the paid period. */
export const PAST_DUE_GRACE_DAYS = 7;

/** Fin de la période en cours : nouveau prélèvement de ce montant, ou fin de l'abonnement résilié. */
export type SubscriptionRenewal = { kind: "renews"; amountCents: number } | { kind: "ends" };

export type PlanBilling = {
  status: PlanStatus | null;
  /** True once a Stripe customer exists (created when the payment page opens, even if abandoned). */
  hasStripeCustomer: boolean;
  /**
   * True when the row carries a Stripe subscription (`stripe_subscription_id`), the only thing the
   * cancellation flow can end. The id itself never reaches the browser.
   */
  hasStripeSubscription: boolean;
  /** End of the grace period when the last renewal failed. */
  graceEndsAt: string | null;
  /**
   * Suspended because the bank reported a dispute on a subscription payment, and Stripe collection
   * is paused for it (`SUBSCRIPTION_DISPUTE_PAUSE_METADATA_KEY`). Display only: access never reads
   * it. The app never sends the dispute id to the browser.
   */
  suspendedByDispute: boolean;
  /** Ce qui arrive à `currentPeriodEnd`, seulement quand c'est certain (`subscriptionRenewal`). */
  renewal?: SubscriptionRenewal;
};

/**
 * Key of `user_subscriptions.metadata` holding the dispute for which Stripe collection is paused,
 * `null` otherwise. Written by the subscription sync (`billing.ts`), read by `PlanBilling`.
 */
export const SUBSCRIPTION_DISPUTE_PAUSE_METADATA_KEY = "stripe_pause_dispute_id";

/**
 * Droits d'un compte tels que le serveur les résout (`resolvePlanEntitlements`) et que l'interface
 * les lit.
 */
export type PlanEntitlements = {
  plan: PlanCode;
  label: string;
  hasAnalysisAccess: boolean;
  currentPeriodEnd: string | null;
  billing?: PlanBilling;
  /**
   * Le plan est Analyse grâce à l'essai gratuit de 7 jours à l'inscription (le mécanisme de l'offre
   * de lancement : compte gratuit surclassé pendant son essai, tant que `app_private.launch_offer`
   * est active). Absent pour un abonné, un compte premium ou un administrateur.
   */
  launchOffer?: true;
  /** Fin de l'essai en cours (ISO), quand la base la connaît. */
  trialEndsAt?: string;
  /** L'essai a été prolongé par l'administrateur : `trialEndsAt` est la fin de la prolongation. */
  trialExtension?: true;
  /** Fin d'un essai terminé (ISO) : le compte est revenu à Découverte. */
  trialEndedAt?: string;
  /** La base refuse l'essai à ce compte (pas le premier de son adresse, adresse jetable). */
  trialDenied?: true;
  limits: PlanLimits;
  features: {
    salesStatistics: FeatureAccess;
    saleFavorites: FeatureAccess;
    salesCsvExport: FeatureAccess;
    multiPropertyAnalysis: FeatureAccess;
    smartAlerts: FeatureAccess;
    realtimeAlertChanges: FeatureAccess;
    watchedZones: FeatureAccess;
    dpeExplorer: FeatureAccess;
    marketDemographics: FeatureAccess;
    marketPriceDistribution: FeatureAccess;
    valueEstimate: FeatureAccess;
    cadastralAnalysis: FeatureAccess;
    nearbyServices: FeatureAccess;
    savedReports: FeatureAccess;
    pdfExport: FeatureAccess;
    urbanPlanning: FeatureAccess;
    streetFacade: FeatureAccess;
    saleHistory: FeatureAccess;
    soldComparables: FeatureAccess;
    activeComparables: FeatureAccess;
    neighborhoodAnalysis: FeatureAccess;
    outcomeGraph: FeatureAccess;
    bidCeiling: FeatureAccess;
    advancedBidScenarios: FeatureAccess;
    dpeMap: FeatureAccess;
    lawyerDirectory: FeatureAccess;
    lawyerReferrals: FeatureAccess;
    audienceTracking: FeatureAccess;
    workspaceCollaboration: FeatureAccess;
  };
};

/**
 * Statuses that mean Stripe holds a live subscription the customer can still manage. The list also
 * sets the statuses for which cancellation is offered (`isCancellableSubscriptionStatus`, button
 * and server): changing it changes both.
 */
const STRIPE_SUBSCRIPTION_STATUSES: readonly string[] = [
  "past_due",
  "paused",
  "trialing",
  "active",
];

/**
 * Statut pour lequel le parcours de résiliation du portail Stripe est proposé (bouton « Résilier mon
 * abonnement » et serveur) : tout abonnement vivant, suspendu (`paused`) compris, car le client peut
 * toujours mettre fin au contrat.
 */
export function isCancellableSubscriptionStatus(status: string | null | undefined): boolean {
  return status != null && STRIPE_SUBSCRIPTION_STATUSES.includes(status);
}

/**
 * True when a real Stripe subscription exists, so the billing portal (not a new
 * checkout) is the way to manage it.  A Stripe customer alone proves nothing:
 * it is created as soon as the payment page opens, even if the visitor leaves.
 * That abandoned checkout leaves a reservation row (`active`, no period end);
 * a real subscription always carries the end of its current period.
 */
export function hasLiveStripeSubscription(
  billing: Pick<PlanBilling, "status" | "hasStripeCustomer"> | null | undefined,
  currentPeriodEnd: string | null | undefined,
): boolean {
  return Boolean(
    billing?.hasStripeCustomer &&
    isCancellableSubscriptionStatus(billing.status) &&
    currentPeriodEnd,
  );
}

/**
 * Boutons du portail Stripe proposés au compte : la même règle pour les boutons (`BillingActions`) et
 * pour l'aide qui les nomme (`AccountPage`).
 * - `manage` : abonné, ou compte premium ou administrateur. Le surclassement de l'essai à
 *   l'inscription (`launchOffer`) n'est pas un abonnement. Un client Stripe seul ne suffit pas : il
 *   existe dès l'ouverture de la page de paiement. Un abonné dont le renouvellement a échoué n'a plus
 *   l'offre mais a encore besoin du portail pour changer de carte.
 * - `cancel` : abonnement encore vivant et pas déjà résilié. Le serveur revérifie l'abonnement et son
 *   statut sur la ligne du compte ; que Stripe accepte la résiliation de chacun des statuts proposés
 *   (`incomplete`, `unpaid` et `paused` se lisent tous `paused`) n'est pas vérifié.
 * - `pastInvoices` : l'abonnement est terminé ; le portail garde ses factures.
 */
export function billingPortalActions(
  plan: Pick<PlanEntitlements, "plan" | "launchOffer" | "currentPeriodEnd" | "billing"> | undefined,
): { manage: boolean; cancel: boolean; pastInvoices: boolean } {
  const billing = plan?.billing;
  const subscribed = Boolean(billing?.hasStripeCustomer && billing.hasStripeSubscription);
  const manage =
    (plan?.plan === "analyse" && !plan.launchOffer) ||
    hasLiveStripeSubscription(billing, plan?.currentPeriodEnd);
  return {
    manage,
    cancel:
      manage &&
      Boolean(billing?.hasStripeSubscription) &&
      isCancellableSubscriptionStatus(billing?.status) &&
      Boolean(plan?.currentPeriodEnd) &&
      billing?.renewal?.kind !== "ends",
    pastInvoices: !manage && subscribed,
  };
}

/** Origine d'une ligne `user_subscriptions` écrite par la prolongation d'essai de l'administrateur. */
export const TRIAL_EXTENSION_SOURCE = "admin_trial_extension";

/**
 * La ligne d'abonnement vient d'une prolongation d'essai de l'administrateur et ne porte aucun
 * abonnement Stripe : c'est un essai, pas un abonnement. Règle TypeScript de
 * `app_private.is_admin_trial_extension` (migration 20261108130000).
 */
export function isTrialExtensionRow(
  row: { stripe_subscription_id?: string | null; metadata?: unknown } | null | undefined,
): boolean {
  if (!row || row.stripe_subscription_id) return false;
  const metadata = row.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  const grant = (metadata as Record<string, unknown>).manual_grant;
  if (!grant || typeof grant !== "object" || Array.isArray(grant)) return false;
  return (grant as Record<string, unknown>).source === TRIAL_EXTENSION_SOURCE;
}

/**
 * Le compte a-t-il un droit Analyse DURABLE : abonnement actif, compte premium ou administrateur,
 * jamais le seul avantage de l'offre de lancement (`launchOffer`, retirable sans préavis) ? C'est
 * la règle TypeScript de `app_private.has_standing_analysis_access`. Réservée aux données qu'un
 * compte gratuit ne doit jamais voir, même pendant l'offre (lien avocat poursuivant ↔ vente).
 */
export function hasStandingAnalysisAccess(
  plan: { hasAnalysisAccess: boolean; launchOffer?: true } | null | undefined,
): boolean {
  return plan?.hasAnalysisAccess === true && plan.launchOffer !== true;
}

export function pastDueGraceEnd(currentPeriodEnd: unknown): string | null {
  if (typeof currentPeriodEnd !== "string") return null;
  const end = new Date(currentPeriodEnd).getTime();
  if (!Number.isFinite(end)) return null;
  return new Date(end + PAST_DUE_GRACE_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

export function isPlanPeriodActive(
  status: unknown,
  currentPeriodEnd: unknown,
  now = new Date(),
): boolean {
  if (status === "past_due") {
    const graceEnd = pastDueGraceEnd(currentPeriodEnd);
    return graceEnd !== null && new Date(graceEnd).getTime() > now.getTime();
  }
  if (!isActivePlanStatus(status)) return false;
  // Un statut d'accès sans fin de période n'ouvre rien (n° 47) : un abonnement réel porte toujours la
  // fin de sa période, une attribution manuelle doit en choisir une. Même règle que
  // `app_private.subscription_grants_access`.
  if (currentPeriodEnd == null || currentPeriodEnd === "") return false;
  if (typeof currentPeriodEnd !== "string") return false;

  const periodEnd = new Date(currentPeriodEnd).getTime();
  return Number.isFinite(periodEnd) && periodEnd > now.getTime();
}

export function featureAccess(plan: PlanCode, feature: FeatureKey): FeatureAccess {
  return PLAN_FEATURES[plan][feature];
}

export function featureIncluded(plan: PlanCode, feature: FeatureKey): boolean {
  return featureAccess(plan, feature) !== "locked";
}
