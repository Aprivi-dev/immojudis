import "server-only";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { ForbiddenError } from "@/lib/api-errors";
import { resolvePlanEntitlements } from "@/lib/entitlements.server";
import type { ExcludedPointsPayload, InvestorProfilePayload } from "@/lib/investor-profile-input";
import {
  INVESTOR_HYPOTHESES,
  toInvestorProfile,
  type InvestorProfileDeleteResponse,
  type InvestorProfileResponse,
} from "@/lib/investor-profile";

const PROFILE_COLUMNS =
  "down_payment_eur,target_margin_pct,works_per_m2_eur,strategy,excluded_points";
const HYPOTHESIS_COLUMNS = INVESTOR_HYPOTHESES.map(([, column]) => column);
/** Tours d'effacement des points quand un enregistrement simultané change la ligne entre deux requêtes. */
const CLEAR_ROUNDS = 2;

type ProfileValues = Omit<
  Database["public"]["Tables"]["user_investor_profiles"]["Update"],
  "user_id" | "created_at" | "updated_at"
>;

/**
 * Profil d'investisseur du compte (n° 93). La table `user_investor_profiles` n'a aucun droit pour
 * anon ni authenticated (invariant des tables récentes, voir la migration 20261110160100) : elle se lit
 * et s'écrit avec le rôle de service, et CHAQUE requête ci-dessous est filtrée sur `auth.userId`, le
 * compte authentifié de la requête. Ne jamais ajouter ici une requête sans ce filtre.
 */
export async function getInvestorProfile({
  auth,
}: {
  auth: SupabaseAuthContext;
}): Promise<InvestorProfileResponse> {
  const { data, error } = await supabaseAdmin
    .from("user_investor_profiles")
    .select(PROFILE_COLUMNS)
    .eq("user_id", auth.userId)
    .maybeSingle();
  if (error) throw error;
  return { profile: data ? toInvestorProfile(data) : null };
}

/**
 * Remplace les hypothèses du profil du compte, sans toucher à ses points à écarter.
 */
export async function saveInvestorProfile({
  auth,
  input,
}: {
  auth: SupabaseAuthContext;
  input: InvestorProfilePayload;
}): Promise<InvestorProfileResponse> {
  return writeProfile(auth, {
    down_payment_eur: input.downPaymentEur ?? null,
    target_margin_pct: input.targetMarginPct ?? null,
    works_per_m2_eur: input.worksPerM2Eur ?? null,
    strategy: input.strategy ?? null,
  });
}

/**
 * Remplace les points à écarter du compte, sans toucher à ses hypothèses. Cocher demande l'offre
 * Analyse ; sans elle, les points enregistrés restent lisibles et peuvent être effacés (`[]`).
 */
export async function saveExcludedPoints({
  auth,
  input,
}: {
  auth: SupabaseAuthContext;
  input: ExcludedPointsPayload;
}): Promise<InvestorProfileResponse> {
  if (!input.excludedPoints.length) return clearExcludedPoints(auth);
  if (!(await resolvePlanEntitlements(auth)).hasAnalysisAccess) {
    throw new ForbiddenError("Mes points à écarter sont réservés à l’offre Analyse.");
  }
  return writeProfile(auth, { excluded_points: input.excludedPoints });
}

/**
 * Une ligne qui garde une hypothèse perd ses points ; une ligne qui n'avait que des points n'a plus
 * d'objet (contrainte `user_investor_profiles_not_empty_check`) : elle est supprimée.
 *
 * Un enregistrement simultané des hypothèses peut changer la ligne entre la mise à jour et la
 * suppression, toutes deux filtrées sur les hypothèses : aucune ne la touche alors. La ligne est
 * relue, et l'effacement reprend tant qu'elle garde des points (`CLEAR_ROUNDS` tours au plus). Seul un
 * état lu est rendu ; sans état établi au bout des tours, une erreur.
 */
async function clearExcludedPoints(auth: SupabaseAuthContext): Promise<InvestorProfileResponse> {
  for (let round = 0; round < CLEAR_ROUNDS; round += 1) {
    const cleared = await supabaseAdmin
      .from("user_investor_profiles")
      .update({ excluded_points: null })
      .eq("user_id", auth.userId)
      .or(HYPOTHESIS_COLUMNS.map((column) => `${column}.not.is.null`).join(","))
      .select(PROFILE_COLUMNS)
      .maybeSingle();
    if (cleared.error) throw cleared.error;
    if (cleared.data) return { profile: toInvestorProfile(cleared.data) };

    let removal = supabaseAdmin.from("user_investor_profiles").delete().eq("user_id", auth.userId);
    for (const column of HYPOTHESIS_COLUMNS) removal = removal.is(column, null);
    const removed = await removal.select("user_id").maybeSingle();
    if (removed.error) throw removed.error;
    if (removed.data) return { profile: null };

    const current = await getInvestorProfile({ auth });
    if (!current.profile?.excludedPoints.length) return current;
  }
  throw new Error("Excluded points not cleared: the profile changed during every round.");
}

/**
 * Écrit ces colonnes sur la ligne du compte (une ligne par compte). Mise à jour d'abord, création si la
 * ligne n'existe pas : pas d'`upsert`, dont la clause « on conflict do update » réécrirait aussi
 * `user_id`, colonne que le compte n'a pas le droit de modifier.
 */
async function writeProfile(
  auth: SupabaseAuthContext,
  values: ProfileValues,
): Promise<InvestorProfileResponse> {
  const update = () =>
    supabaseAdmin
      .from("user_investor_profiles")
      .update(values)
      .eq("user_id", auth.userId)
      .select(PROFILE_COLUMNS)
      .maybeSingle();

  const updated = await update();
  if (updated.error) throw updated.error;
  if (updated.data) return { profile: toInvestorProfile(updated.data) };

  const inserted = await supabaseAdmin
    .from("user_investor_profiles")
    .insert({ user_id: auth.userId, ...values })
    .select(PROFILE_COLUMNS)
    .single();
  if (!inserted.error) return { profile: toInvestorProfile(inserted.data) };
  // Deux enregistrements simultanés : l'autre a créé la ligne entre-temps, on la met à jour.
  if (inserted.error.code !== "23505") throw inserted.error;
  const retried = await update();
  if (retried.error) throw retried.error;
  if (!retried.data) throw inserted.error;
  return { profile: toInvestorProfile(retried.data) };
}

/** La personne efface son profil, à tout moment. */
export async function deleteInvestorProfile({
  auth,
}: {
  auth: SupabaseAuthContext;
}): Promise<InvestorProfileDeleteResponse> {
  const { data, error } = await supabaseAdmin
    .from("user_investor_profiles")
    .delete()
    .eq("user_id", auth.userId)
    .select("user_id")
    .maybeSingle();
  if (error) throw error;
  return { ok: true, removed: Boolean(data) };
}
