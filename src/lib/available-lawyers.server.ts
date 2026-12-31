import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

/**
 * Avocats qui peuvent recevoir une demande de mise en relation, mise en avant payante ou non : la seule règle, pour
 * l'acheteur, le tour de rôle et l'administrateur. Lue par le serveur : la base ne montre aux navigateurs que les
 * avocats mis en avant.
 */
export function availableLawyers<const Columns extends string>(columns: Columns) {
  return supabaseAdmin
    .from("referenced_lawyers")
    .select(columns)
    .eq("status", "active")
    .eq("accepts_judicial_auctions", true);
}
