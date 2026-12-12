import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { ForbiddenError, PublicApiError } from "@/lib/api-errors";
import { assertFeatureEntitlement } from "@/lib/entitlements.server";
import { assertSaleFavoritesAvailable } from "@/lib/favorites";
import {
  emptyFavoriteDossier,
  toFavoriteDossier,
  type FavoriteDossierPayload,
  type PreparationStepsDone,
  type FavoriteDossierResponse,
  type FavoriteDossierRow,
} from "@/lib/favorite-dossier-shared";
import { validEnteredSurface } from "@/lib/surface";
import type { VisitChecks } from "@/lib/visit-checks";

// Sans repli : `visit_checks` (migration 20261217100000) doit exister avant le déploiement de ce code.
const DOSSIER_COLUMNS =
  "sale_id,personal_status,personal_status_updated_at,bid_ceiling_eur,bid_ceiling_saved_at,user_surface_m2,preparation_steps,visit_checks";

const VISIT_CHECKS_RESERVED =
  "L’enregistrement des réponses de la liste de visite demande l’offre Analyse ou cette vente débloquée.";

/**
 * « Mon dossier » gratuit (point 68) du compte sur une vente suivie. Ouvert à tout compte qui a les
 * favoris (Découverte comprise), réponses à la liste de visite comprises : un abonnement terminé ne
 * les cache pas. Une vente non suivie rend un dossier vide (`followed: false`).
 */
export async function getFavoriteDossier({
  auth,
  saleId,
}: {
  auth: SupabaseAuthContext;
  saleId: string;
}): Promise<FavoriteDossierResponse> {
  await assertSaleFavoritesAvailable(auth);
  const { data, error } = await auth.supabase
    .from("user_favorites")
    .select(DOSSIER_COLUMNS)
    .eq("user_id", auth.userId)
    .eq("sale_id", saleId)
    .maybeSingle<FavoriteDossierRow>();
  if (error) throw error;
  return { dossier: data ? toFavoriteDossier(data) : emptyFavoriteDossier(saleId) };
}

/**
 * Surface que le compte a lue dans les pièces et saisie dans « Mon dossier » pour cette vente, ou
 * `null` (vente non suivie, aucune saisie). La RLS de `user_favorites`
 * (propriétaire seul) tient la frontière ; le filtre `user_id` est la même règle côté application.
 */
export async function getFavoriteEnteredSurface({
  auth,
  saleId,
}: {
  auth: SupabaseAuthContext;
  saleId: string;
}): Promise<number | null> {
  const { data, error } = await auth.supabase
    .from("user_favorites")
    .select("user_surface_m2")
    .eq("user_id", auth.userId)
    .eq("sale_id", saleId)
    .maybeSingle<{ user_surface_m2: number | string | null }>();
  if (error) throw error;
  const value = data?.user_surface_m2 == null ? null : Number(data.user_surface_m2);
  return validEnteredSurface(value);
}

/**
 * Enregistre les champs demandés de « Mon dossier » sur la ligne de favori du compte. Rien n'est écrit
 * pour une vente non suivie : la personne la suit d'abord. Les champs absents de la demande ne sont pas
 * touchés ; `null` efface. La RLS (propriétaire seul, colonnes du dossier seules modifiables) tient la
 * frontière en base ; le filtre `user_id` ci-dessous est la même règle, côté application. La surface
 * n'est écrite que sur cette ligne : jamais dans le catalogue.
 *
 * Une réponse à la liste de visite demande le droit `workspace.visitChecks` : l'offre Analyse, ou le
 * déblocage (ou l'achat) de cette vente. Sans lui, la demande entière est refusée (403) avant toute
 * écriture ; `{}`, qui efface les réponses, reste permis à tous. La base refuse aussi (42501) l'écriture
 * de réponses par un compte sans ce droit (migration 20261218100000), rendue ici par le même 403 ; avant
 * cette migration, seule la garde du serveur refuse.
 */
export async function saveFavoriteDossier({
  auth,
  input,
}: {
  auth: SupabaseAuthContext;
  input: FavoriteDossierPayload;
}): Promise<FavoriteDossierResponse> {
  const plan = await assertSaleFavoritesAvailable(auth);

  const changes: {
    personal_status?: string | null;
    bid_ceiling_eur?: number | null;
    user_surface_m2?: number | null;
    preparation_steps?: PreparationStepsDone;
    visit_checks?: VisitChecks;
  } = {};
  if (input.personalStatus !== undefined) changes.personal_status = input.personalStatus;
  if (input.bidCeilingEur !== undefined) changes.bid_ceiling_eur = input.bidCeilingEur;
  if (input.userSurfaceM2 !== undefined) changes.user_surface_m2 = input.userSurfaceM2;
  if (input.preparationSteps !== undefined) changes.preparation_steps = input.preparationSteps;
  const writesAnswers =
    input.visitChecks !== undefined && Object.keys(input.visitChecks).length > 0;
  if (input.visitChecks !== undefined) {
    if (writesAnswers) {
      await assertFeatureEntitlement(auth, "workspace.visitChecks", VISIT_CHECKS_RESERVED, {
        saleId: input.saleId,
        plan,
      });
    }
    changes.visit_checks = input.visitChecks;
  }

  const { data, error } = await auth.supabase
    .from("user_favorites")
    .update(changes)
    .eq("user_id", auth.userId)
    .eq("sale_id", input.saleId)
    .select(DOSSIER_COLUMNS)
    .maybeSingle<FavoriteDossierRow>();
  if (error) {
    if (writesAnswers && error.code === "42501") throw new ForbiddenError(VISIT_CHECKS_RESERVED);
    throw error;
  }
  if (!data) {
    throw new PublicApiError(
      "Suivez d’abord cette vente (le cœur) pour enregistrer votre dossier.",
      404,
    );
  }
  return { dossier: toFavoriteDossier(data) };
}
