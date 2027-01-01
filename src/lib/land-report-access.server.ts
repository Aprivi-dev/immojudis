import "server-only";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { assertFeatureEntitlementVia } from "@/lib/entitlements.server";

/**
 * Les droits du dossier du terrain et de son résumé : l'offre, ou le déblocage de cette vente, les ouvre tous les deux.
 * Contrôlés ensemble, avant toute lecture de la vente : un compte sans droit n'apprend pas si un dossier existe.
 */
export async function assertLandReportAccess(auth: SupabaseAuthContext, saleId: string) {
  const [access] = await Promise.all([
    assertFeatureEntitlementVia(
      auth,
      "property.urbanPlanning",
      "L’analyse du PLU et des risques est réservée à l’offre Analyse.",
      { saleId },
    ),
    assertFeatureEntitlementVia(
      auth,
      "property.cadastralAnalysis",
      "L’analyse cadastrale est réservée à l’offre Analyse.",
      { saleId },
    ),
  ]);
  return access;
}
