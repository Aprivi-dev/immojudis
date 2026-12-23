import { getSupabase } from "@/integrations/supabase/lazy";
import { listingVisits } from "@/lib/sale-listing";
import { DETAIL_VIEW, DISCOVERY_VIEW } from "@/lib/sale-views";
import type { AuctionSale } from "@/lib/types";

/**
 * Créneaux de visite publiés d'une vente comparée, lus par un compte avec ses droits ; `null` : vente non
 * lisible. Leur texte peut contenir l'adresse : ils ne passent jamais par `ComparedSale`.
 *
 * À part de `comparison-facts.ts` : la page qui ouvre le comparateur a déjà `sale-listing.ts`, la fenêtre
 * chargée à la demande le recopierait (mesuré : environ 110 Ko de JavaScript au total).
 */
export async function fetchComparedVisits(
  saleId: string,
  { discovery }: { discovery: boolean },
): Promise<string[] | null> {
  const client = await getSupabase();
  const { data, error } = await client
    .from((discovery ? DISCOVERY_VIEW : DETAIL_VIEW) as typeof DETAIL_VIEW)
    .select("id,visit_dates,source_blocks,source_description,description,sale_procedure")
    .eq("id", saleId)
    .maybeSingle();
  if (error) throw error;
  return data ? listingVisits(data as unknown as AuctionSale) : null;
}
