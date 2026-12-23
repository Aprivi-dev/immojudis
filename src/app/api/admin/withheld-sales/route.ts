import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { adminRoute } from "@/lib/admin-route-deadline";
import { withheldSalesRows, type WithheldSalesSummary } from "@/lib/admin-withheld-sales";

// Délai maximal des routes admin : 30 s (voir src/lib/admin-route-deadline.ts).
export const maxDuration = 30;

/** Ventes masquées et annonces refusées par source et par motif. Administrateur seulement. */
export const GET = adminRoute(
  {
    scope: "admin.withheld-sales.read",
    fallbackMessage: "Ventes masquées et annonces refusées indisponibles",
    guard: "admin",
  },
  async () => {
    const { data, error } = await supabaseAdmin.rpc("admin_withheld_sales_summary");
    if (error) throw error;
    return { rows: withheldSalesRows(data as unknown as WithheldSalesSummary) };
  },
);
