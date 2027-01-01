import { apiDownload, apiRequest } from "./client-api-core";
import { downloadBlob } from "@/lib/download-blob";
import type { LandSummary, LandSummaryResponse } from "./land-report-summary";
import type { LandReport } from "./land-report-types";

/** Juste sous la durée maximale de la route du rapport (`maxDuration = 180`). */
const LAND_REPORT_TIMEOUT_MS = 175_000;

/** Le dossier complet et son résumé ; calculés par le serveur si rien n'est prêt (`refresh` : toujours). */
export async function fetchSaleLandDossier(
  saleId: string,
  refresh = false,
): Promise<{ report: LandReport; summary: LandSummary }> {
  const path = `/api/v1/sales/${encodeURIComponent(saleId)}/land-report${refresh ? "?refresh=1" : ""}`;
  return apiRequest(path, { timeoutMs: LAND_REPORT_TIMEOUT_MS });
}

export async function fetchSaleLandReport(saleId: string, refresh = false): Promise<LandReport> {
  return (await fetchSaleLandDossier(saleId, refresh)).report;
}

/** Le résumé s'il est prêt ; `pending` : `fetchSaleLandDossier` le calcule. */
export async function fetchSaleLandSummary(saleId: string): Promise<LandSummaryResponse> {
  return apiRequest(`/api/v1/sales/${encodeURIComponent(saleId)}/land-summary`);
}

export async function downloadSaleLandReport(saleId: string): Promise<void> {
  const { blob, filename } = await apiDownload(
    `/api/v1/sales/${encodeURIComponent(saleId)}/land-report?format=pdf`,
    { timeoutMs: LAND_REPORT_TIMEOUT_MS },
    `immojudis-plu-risques-${saleId}.pdf`,
  );
  downloadBlob(blob, filename);
}
