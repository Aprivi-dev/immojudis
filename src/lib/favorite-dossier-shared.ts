import {
  SALE_WORKSPACE_STATUSES,
  SALE_WORKSPACE_STATUS_LABELS,
  type SaleWorkspaceStatus,
} from "@/lib/sale-workspace-shared";
import { MAX_SIMULATOR_AMOUNT_EUR } from "@/lib/simulator-limits";
import { MAX_ENTERED_SURFACE_M2, validEnteredSurface } from "@/lib/surface";
import { normalizeVisitChecks, type VisitChecks } from "@/lib/visit-checks";

/**
 * « Mon dossier » gratuit (point 68) : le statut personnel et l'enchère plafond d'une vente suivie.
 *
 * Les statuts sont ceux de l'espace de travail (`sale_workspaces.tracking_status`), repris tels
 * quels : même liste, mêmes libellés. Le stockage est gratuit (colonnes de `user_favorites`) ; le
 * calculateur de l'enchère plafond et les outils d'analyse restent soumis à leurs droits.
 */
export const FAVORITE_DOSSIER_STATUSES = SALE_WORKSPACE_STATUSES;
export type FavoriteDossierStatus = SaleWorkspaceStatus;

export function favoriteDossierStatusLabel(status: FavoriteDossierStatus): string {
  return SALE_WORKSPACE_STATUS_LABELS[status];
}

/** Une valeur inconnue en base s'affiche comme absente : on ne la remplace par aucun statut. */
export function normalizeFavoriteDossierStatus(value: unknown): FavoriteDossierStatus | null {
  return typeof value === "string" &&
    (FAVORITE_DOSSIER_STATUSES as readonly string[]).includes(value)
    ? (value as FavoriteDossierStatus)
    : null;
}

/**
 * Étapes de la liste « Préparer mon audience » qu'un compte coche sur une vente suivie (N19, palier 2).
 * Seule liste des clés : le schéma de `/api/favorites/dossier` la reprend ; la contrainte de la base
 * (migration 20261214100000) la répète, et un test vérifie que les deux concordent.
 */
export const PREPARATION_STEP_KEYS = ["visite", "pieces", "avocat", "garantie"] as const;
export type PreparationStepKey = (typeof PREPARATION_STEP_KEYS)[number];
export type PreparationStepsDone = Record<PreparationStepKey, boolean>;

/** Une étape absente ou d'une valeur inattendue en base compte comme non faite. */
export function normalizePreparationSteps(value: unknown): PreparationStepsDone {
  const stored = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return Object.fromEntries(
    PREPARATION_STEP_KEYS.map((key) => [key, stored[key] === true]),
  ) as PreparationStepsDone;
}

/** Ce que disent « Mon dossier » et la liste des étapes d'une enchère plafond enregistrée. */
export const BID_CEILING_SAVED_TEXT = "Enchère plafond enregistrée";

// Les schémas de la route sont dans `favorite-dossier-input.ts` : ce module est importé par des
// composants du navigateur, qui n'ont pas à embarquer zod.
export type { FavoriteDossierInput, FavoriteDossierPayload } from "@/lib/favorite-dossier-input";

export type FavoriteDossier = {
  saleId: string;
  /** La vente est dans les favoris du compte : sans cela, aucun dossier à lire ni à écrire. */
  followed: boolean;
  personalStatus: FavoriteDossierStatus | null;
  personalStatusUpdatedAt: string | null;
  bidCeilingEur: number | null;
  bidCeilingSavedAt: string | null;
  /**
   * Surface que le compte a lue dans les pièces (« Surface lue dans les pièces »), en m², quand
   * l'annonce ne la publie pas. Saisie par la personne, pour son seul calcul : jamais recopiée au
   * catalogue, ni dans les statistiques ni dans les alertes ; effacée avec le favori et le compte.
   */
  userSurfaceM2: number | null;
  /**
   * Étapes cochées dans la liste « Préparer mon audience ». `null` : la vente n'est pas suivie, et la
   * liste n'a pas de cases.
   */
  preparationSteps: PreparationStepsDone | null;
  /**
   * Réponses « Vu » / « Pas pu voir » à « Ma liste pour la visite » (`visit-checks.ts`). `null` : la
   * vente n'est pas suivie. Lisibles par leur propriétaire quelle que soit son offre ; les écrire demande
   * le droit `workspace.visitChecks`, les effacer (`{}`) non.
   */
  visitChecks: VisitChecks | null;
};

export type FavoriteDossierResponse = { dossier: FavoriteDossier };

/**
 * Plus petite enchère plafond admise, en euros : celle du schéma de `/api/favorites/dossier` et de la
 * saisie. Un plafond de 0 € n'est pas une enchère.
 */
export const MIN_BID_CEILING_EUR = 1;

/** L'enchère plafond enregistrée. Une ancienne valeur sous `MIN_BID_CEILING_EUR` compte comme absente. */
export function savedBidCeiling(
  dossier: Partial<Pick<FavoriteDossier, "bidCeilingEur">> | null | undefined,
): number | null {
  return dossier?.bidCeilingEur != null && dossier.bidCeilingEur >= MIN_BID_CEILING_EUR
    ? dossier.bidCeilingEur
    : null;
}

/** Ce que « Mon dossier » porte sur la ligne du favori, et que le retrait du favori efface avec elle. */
export type FavoriteDossierContent = Pick<
  FavoriteDossier,
  "personalStatus" | "bidCeilingEur" | "userSurfaceM2" | "preparationSteps" | "visitChecks"
>;

/** Les seuls champs remplis d'un dossier, sous la forme qu'accepte `/api/favorites/dossier`. */
export type FilledFavoriteDossierFields = {
  personalStatus?: FavoriteDossierStatus;
  bidCeilingEur?: number;
  userSurfaceM2?: number;
  /** Les quatre étapes : la route remplace l'objet entier. */
  preparationSteps?: PreparationStepsDone;
  /** Les réponses enregistrées, toutes : la route remplace l'objet entier. */
  visitChecks?: VisitChecks;
};

/**
 * Seule règle de « ce dossier contient quelque chose » : un statut connu, une enchère plafond
 * enregistrée (`savedBidCeiling`), une surface saisie admise, au moins une étape cochée, au moins une
 * réponse à « Ma liste pour la visite ». Chaque champ
 * rendu passe le schéma de `/api/favorites/dossier`. La confirmation du retrait d'un favori y lit ce
 * qui sera effacé ; « Annuler » y lit ce qu'il faut réécrire.
 */
export function filledFavoriteDossierFields(
  dossier: Partial<FavoriteDossierContent> | null | undefined,
): FilledFavoriteDossierFields {
  const fields: FilledFavoriteDossierFields = {};
  if (!dossier) return fields;
  const personalStatus = normalizeFavoriteDossierStatus(dossier.personalStatus);
  if (personalStatus) fields.personalStatus = personalStatus;
  const bidCeilingEur = savedBidCeiling(dossier);
  if (bidCeilingEur != null) fields.bidCeilingEur = bidCeilingEur;
  const userSurfaceM2 = validEnteredSurface(dossier.userSurfaceM2);
  if (userSurfaceM2 != null) fields.userSurfaceM2 = userSurfaceM2;
  const preparationSteps = normalizePreparationSteps(dossier.preparationSteps);
  if (PREPARATION_STEP_KEYS.some((key) => preparationSteps[key])) {
    fields.preparationSteps = preparationSteps;
  }
  const visitChecks = normalizeVisitChecks(dossier.visitChecks);
  if (Object.keys(visitChecks).length) fields.visitChecks = visitChecks;
  return fields;
}

export function favoriteDossierHasContent(
  dossier: Partial<FavoriteDossierContent> | null | undefined,
): boolean {
  return Object.keys(filledFavoriteDossierFields(dossier)).length > 0;
}

export type FavoriteDossierRow = {
  sale_id: string;
  personal_status: string | null;
  personal_status_updated_at: string | null;
  bid_ceiling_eur: number | null;
  bid_ceiling_saved_at: string | null;
  /** Absente tant que la migration 20261112100000 n'est pas appliquée. PostgREST rend un `numeric` en nombre. */
  user_surface_m2?: number | string | null;
  preparation_steps: unknown;
  visit_checks: unknown;
};

export function toFavoriteDossier(row: FavoriteDossierRow): FavoriteDossier {
  return {
    saleId: row.sale_id,
    followed: true,
    personalStatus: normalizeFavoriteDossierStatus(row.personal_status),
    personalStatusUpdatedAt: row.personal_status_updated_at,
    bidCeilingEur: typeof row.bid_ceiling_eur === "number" ? row.bid_ceiling_eur : null,
    bidCeilingSavedAt: row.bid_ceiling_saved_at,
    userSurfaceM2: validEnteredSurface(
      row.user_surface_m2 == null ? null : Number(row.user_surface_m2),
    ),
    preparationSteps: normalizePreparationSteps(row.preparation_steps),
    visitChecks: normalizeVisitChecks(row.visit_checks),
  };
}

const BID_CEILING_FORMAT = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });

/** Un montant à l'écran, séparateurs français (« 185 000 »), sans symbole : le « € » est à côté. */
export function formatBidCeilingInput(amount: number): string {
  return BID_CEILING_FORMAT.format(amount);
}

export type BidCeilingInputResult = { ok: true; value: number } | { ok: false; message: string };

/**
 * Lit le montant saisi dans le champ « Mon enchère plafond » : espaces (dont insécables) et « € »
 * ignorés, virgule ou point décimal. Un point suivi de trois chiffres (« 185.000 ») est refusé plutôt
 * que lu 185 € : mieux vaut une erreur qu'un plafond divisé par mille. Mêmes bornes que le schéma
 * du serveur (au moins 1 €, au plus `MAX_SIMULATOR_AMOUNT_EUR`).
 */
export function parseBidCeilingInput(raw: string): BidCeilingInputResult {
  const cleaned = raw.replace(/[\s\u00a0\u202f€]/g, "").replace(",", ".");
  if (cleaned === "") {
    return { ok: false, message: "Saisissez un montant en euros, par exemple 185 000." };
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) {
    return {
      ok: false,
      message: "Saisissez un montant en euros, en chiffres seulement, par exemple 185 000.",
    };
  }
  const value = Math.round(Number(cleaned));
  if (value < MIN_BID_CEILING_EUR) {
    return { ok: false, message: "L’enchère plafond doit être supérieure à 0 €." };
  }
  if (value > MAX_SIMULATOR_AMOUNT_EUR) {
    return {
      ok: false,
      message: `Le montant ne peut pas dépasser ${formatBidCeilingInput(MAX_SIMULATOR_AMOUNT_EUR)} €.`,
    };
  }
  return { ok: true, value };
}

export function emptyFavoriteDossier(saleId: string): FavoriteDossier {
  return {
    saleId,
    followed: false,
    personalStatus: null,
    personalStatusUpdatedAt: null,
    bidCeilingEur: null,
    bidCeilingSavedAt: null,
    userSurfaceM2: null,
    preparationSteps: null,
    visitChecks: null,
  };
}

const SURFACE_FORMAT = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

/** Une surface à l'écran, virgule décimale française (« 54,5 »), sans unité : « m² » est à côté. */
export function formatSurfaceInput(value: number): string {
  return SURFACE_FORMAT.format(value);
}

export type SurfaceInputResult = { ok: true; value: number } | { ok: false; message: string };

/**
 * Lit la surface saisie dans « Surface lue dans les pièces » : espaces et « m² » ignorés, virgule ou
 * point décimal, deux décimales au plus. Mêmes bornes que le schéma du serveur et la contrainte de la
 * base : strictement plus de 0 m², au plus `MAX_ENTERED_SURFACE_M2`.
 */
export function parseSurfaceInput(raw: string): SurfaceInputResult {
  const cleaned = raw
    .replace(/m²|m2/gi, "")
    .replace(/[\s\u00a0\u202f]/g, "")
    .replace(",", ".");
  if (cleaned === "") {
    return { ok: false, message: "Saisissez une surface en m², par exemple 54." };
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) {
    return {
      ok: false,
      message: "Saisissez une surface en m², en chiffres seulement, par exemple 54 ou 54,5.",
    };
  }
  const value = Number(cleaned);
  if (!(value > 0)) return { ok: false, message: "La surface doit être supérieure à 0 m²." };
  if (value > MAX_ENTERED_SURFACE_M2) {
    return {
      ok: false,
      message: `La surface ne peut pas dépasser ${formatSurfaceInput(MAX_ENTERED_SURFACE_M2)} m².`,
    };
  }
  return { ok: true, value };
}
