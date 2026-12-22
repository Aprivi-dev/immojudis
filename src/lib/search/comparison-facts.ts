import { getSupabase } from "@/integrations/supabase/lazy";

/**
 * Faits publics d'une vente, lus à l'ouverture du comparateur. Ils ne passent jamais par `ComparedSale` : rien
 * d'ici ne s'enregistre ni ne se partage. Chaque lecture lève en cas de panne, pour que seules ses
 * cases disent « Non disponible ».
 */
export type ComparedSaleDetails = { hasVisitDates: boolean; documentCount: number };

/** Faits publics d'une vente ; `null` : elle est passée ou n'est plus au catalogue. */
export async function fetchComparedDetails(saleId: string): Promise<ComparedSaleDetails | null> {
  const client = await getSupabase();
  const { data, error } = await client.rpc("get_public_sale_details", { p_sale_id: saleId });
  if (error) throw error;
  const row = data?.[0];
  return row
    ? { hasVisitDates: row.has_visit_dates === true, documentCount: row.document_count ?? 0 }
    : null;
}

/** Position publique de la mise à prix (`PublicMarketGapBand`) ; `null` : la base n'a rien à en dire. */
export async function fetchComparedMarketBand(saleId: string): Promise<string | null> {
  const client = await getSupabase();
  const { data, error } = await client.rpc("get_public_sale_market_gap_band", {
    p_sale_id: saleId,
  });
  if (error) throw error;
  return data ?? null;
}
