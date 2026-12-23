import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { errorCode } from "@/lib/log-error-code";
import { PARTIAL_RIGHTS_KINDS_SELECT, partialRightKinds } from "@/lib/partial-rights";

/**
 * L'annonce de cette vente mentionne un droit partiel : lu à la source, sans attendre que l'estimation
 * (et sa bande publique) soit recalculée. `null` : lecture en échec, on ne sait pas. Seuls les codes sont
 * lus, avec le rôle de service ; l'extrait de l'annonce reste dans la base.
 */
export async function saleMentionsPartialRights(saleId: string): Promise<boolean | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from("auction_sales")
      .select(PARTIAL_RIGHTS_KINDS_SELECT)
      .eq("id", saleId)
      .maybeSingle();
    if (error) throw error;
    return data ? partialRightKinds(data.property_rights_kinds).length > 0 : null;
  } catch (error) {
    console.warn(JSON.stringify({ scope: "sale.partial-rights", code: errorCode(error) }));
    return null;
  }
}
