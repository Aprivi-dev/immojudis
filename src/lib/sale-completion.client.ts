import { getSupabase } from "@/integrations/supabase/lazy";
import { saleCompletionSentence } from "@/lib/sale-completion";

/**
 * « Complété le… » de la fiche, lu par le navigateur. La base décide qui le reçoit (vente débloquée, accès Analyse).
 */
export async function getSaleCompletion(saleId: string): Promise<string | null> {
  const supabase = await getSupabase();
  const { data, error } = await supabase.rpc("get_sale_completion", { p_sale_id: saleId });
  if (error) throw error;
  return saleCompletionSentence(data);
}
