import { getSupabase } from "@/integrations/supabase/lazy";

/**
 * Lectures légères des favoris depuis le navigateur (la RLS les limite au compte), pour les écrans qui n'ont
 * pas besoin des ventes elles-mêmes. La liste complète et toute écriture passent par `/api/favorites`
 * (`client-api/favorites.ts`).
 */

/** Parmi ces ventes, celles que le compte suit. */
export async function readFollowedSaleIds(
  userId: string,
  saleIds: readonly string[],
): Promise<string[]> {
  const { data, error } = await (await getSupabase())
    .from("user_favorites")
    .select("sale_id")
    .eq("user_id", userId)
    .in("sale_id", saleIds);
  if (error) throw error;
  return data.map(({ sale_id }) => sale_id);
}

/** Les favoris les plus récents du compte, avec ce que « Mon dossier » en sait (statut, plafond). */
export async function readRecentFavorites(userId: string, limit: number) {
  const { data, error } = await (await getSupabase())
    .from("user_favorites")
    .select("sale_id,personal_status,bid_ceiling_eur")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data;
}
