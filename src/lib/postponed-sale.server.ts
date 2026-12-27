import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { chunks } from "@/lib/chunks";
import { DETAIL_VIEW } from "@/lib/sale-views";

/**
 * Nouvelles dates connues de ces ventes reportées (`postponed_new_date`). Une lecture en échec n'arrête
 * pas la page : la date y reste « à confirmer ».
 */
export async function readPostponedNewDates(
  saleIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const dates = new Map<string, string>();
  for (const ids of chunks(saleIds)) {
    const { data, error } = await supabaseAdmin
      .from(DETAIL_VIEW)
      .select("id,postponed_new_date")
      .in("id", ids)
      .not("postponed_new_date", "is", null);
    if (error) {
      console.warn("[ventes reportées] Nouvelles dates indisponibles:", error.message);
      break;
    }
    for (const row of data) {
      if (row.id && row.postponed_new_date) dates.set(row.id, row.postponed_new_date);
    }
  }
  return dates;
}
