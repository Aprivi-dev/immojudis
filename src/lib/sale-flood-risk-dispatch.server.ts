import "server-only";
import { serverEnv } from "@/lib/env";
import { dispatchScheduledWorkflow } from "@/lib/github-workflow-dispatch.server";

/** Workflow GitHub qui observe le risque d'inondation (voir `.github/workflows/sale-flood-risk.yml`). */
export const SALE_FLOOD_RISK_WORKFLOW = "sale-flood-risk.yml";

/**
 * Le traitement d'inondation tourne-t-il dans la route de Vercel ? Non par défaut : depuis le 27/10/2026, Géorisques
 * coupe les connexions venant de Vercel (`ECONNRESET`) ; les appels partent donc de GitHub Actions.
 * `SALE_FLOOD_RISK_RUNNER=vercel` revient aux appels depuis la route.
 */
export function saleFloodRiskRunsOnVercel(): boolean {
  return serverEnv().saleFloodRisk.runner?.toLowerCase() === "vercel";
}

export function dispatchSaleFloodRiskWorkflow(
  fetcher?: typeof fetch,
): Promise<Record<string, unknown>> {
  return dispatchScheduledWorkflow(SALE_FLOOD_RISK_WORKFLOW, "d'inondation", fetcher);
}
