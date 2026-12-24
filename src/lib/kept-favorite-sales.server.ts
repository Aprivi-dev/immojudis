import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { KeptFavoriteSale } from "@/lib/kept-favorite-sales";

/**
 * Parmi les favoris que le catalogue ne publie plus, les ventes gardées après leur date. La base seule
 * les reconnaît (`app_private.kept_favorite_sale_ids`, lue aussi par la limite des favoris) et ne rend
 * que des colonnes publiques.
 */
export async function listKeptFavoriteSales(
  userId: string,
  unavailable: readonly { sale_id: string; bid_ceiling_eur: number | null }[],
): Promise<KeptFavoriteSale[]> {
  if (!unavailable.length) return [];
  const { data, error } = await supabaseAdmin.rpc("list_kept_favorite_sales", {
    p_user_id: userId,
  });
  // Site déployé avant la migration : ces ventes restent parmi les annonces retirées.
  if (error?.code === "PGRST202") return [];
  if (error) throw error;
  const favorites = new Map(unavailable.map((row) => [row.sale_id, row]));
  return (data ?? []).flatMap((sale) => {
    const favorite = favorites.get(sale.sale_id);
    if (!favorite) return [];
    return [
      {
        saleId: sale.sale_id,
        postponed: sale.postponed,
        city: sale.city,
        department: sale.department,
        propertyType: sale.property_type,
        surfaceM2: sale.app_surface_m2,
        tribunalName: sale.tribunal_name,
        startingPriceEur: sale.starting_price_eur,
        saleDate: sale.sale_date,
        lawyerName: sale.lawyer_name,
        bidCeilingEur: favorite.bid_ceiling_eur,
      },
    ];
  });
}
