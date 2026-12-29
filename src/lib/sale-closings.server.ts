import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { saleClosesAt } from "@/lib/sale-window";

/** Bien au-dessus du nombre de ventes ouvertes en même temps. */
const MAX_ROWS = 1_000;

/**
 * Clôture des ventes ouvertes aux offres plusieurs jours (`saleClosesAt`, la règle de la fiche), par
 * identifiant. La recherche publique ne rend que `sale_date`, qui peut en être l'ouverture. Une seule lecture
 * pour toutes les ventes ; en échec, elle n'arrête pas la page, qui garde `sale_date`.
 */
export async function readSaleClosings(
  now: Date = new Date(),
): Promise<ReadonlyMap<string, string>> {
  // Deux jours de marge : ce filtre compare des textes, dont le décalage horaire peut différer.
  const since = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await supabaseAdmin
    .from("auction_sales")
    .select(
      "id,sale_date,sale_venue_type,sale_window:sale_procedure->sale_window,sale_session:sale_procedure->sale_session,sale_timezone:sale_procedure->sale_timezone",
    )
    // Avant les JSON, lourds à lire : l'index du statut écarte les ventes passées. Une vente reportée suit sa
    // nouvelle date, une audience au tribunal n'a pas de clôture.
    .in("status", ["upcoming", "unknown"])
    .neq("sale_venue_type", "tribunal")
    .or(
      `sale_procedure->sale_window->>closes_at.gte.${since},sale_procedure->sale_session->>closes_at.gte.${since}`,
    )
    .order("id")
    .limit(MAX_ROWS);
  const closings = new Map<string, string>();
  if (error) {
    console.warn("[ventes ouvertes plusieurs jours] Clôtures indisponibles:", error.message);
    return closings;
  }
  for (const { id, sale_date, sale_venue_type, ...sale_procedure } of data) {
    const closesAt = saleClosesAt({ sale_date, sale_venue_type, sale_procedure });
    if (closesAt) closings.set(id, closesAt);
  }
  return closings;
}
