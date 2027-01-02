import { apiDownload, apiFetch, apiRequest, readJson } from "./client-api-core";
import { downloadBlob } from "@/lib/download-blob";
import type { LandPhotoPeriod } from "./land-photo";
import type { LandSummary, LandSummaryResponse } from "./land-report-summary";
import type { LandReport } from "./land-report-types";

/** Juste sous la durée maximale de la route du rapport (`maxDuration = 180`). */
const LAND_REPORT_TIMEOUT_MS = 175_000;

type LandDossier = { report: LandReport; summary: LandSummary };

/** Le bloc « La parcelle » et le dossier complet demandent la même lecture, qui peut compter dans le quota du jour. */
const dossiersInFlight = new Map<string, Promise<LandDossier>>();

/** Le dossier complet et son résumé ; calculés par le serveur si rien n'est prêt (`refresh` : toujours). */
export async function fetchSaleLandDossier(saleId: string, refresh = false): Promise<LandDossier> {
  const path = `/api/v1/sales/${encodeURIComponent(saleId)}/land-report${refresh ? "?refresh=1" : ""}`;
  const shared = dossiersInFlight.get(path);
  if (shared) return shared;
  const request = apiRequest<LandDossier>(path, { timeoutMs: LAND_REPORT_TIMEOUT_MS }).finally(() =>
    dossiersInFlight.delete(path),
  );
  dossiersInFlight.set(path, request);
  return request;
}

export async function fetchSaleLandReport(saleId: string, refresh = false): Promise<LandReport> {
  return (await fetchSaleLandDossier(saleId, refresh)).report;
}

/** Le résumé s'il est prêt ; `pending` : `fetchSaleLandDossier` le calcule. */
export async function fetchSaleLandSummary(saleId: string): Promise<LandSummaryResponse> {
  return apiRequest(`/api/v1/sales/${encodeURIComponent(saleId)}/land-summary`);
}

/** `year` : `null` quand elle n'est pas connue. `bbox` : ce que la photo montre, à comparer au cadre du contour. */
export type SaleLandPhoto = { blob: Blob; year: number | null; bbox: number[] };

/** Une photo aérienne de la parcelle ; `null` si l'IGN n'en a pas à cette date. */
export async function fetchSaleLandPhoto(
  saleId: string,
  period: LandPhotoPeriod,
): Promise<SaleLandPhoto | null> {
  const response = await apiFetch(
    `/api/v1/sales/${encodeURIComponent(saleId)}/land-photo?period=${period}`,
  );
  if (response.status === 404) return null;
  if (!response.ok) await readJson(response);
  const year = response.headers.get("x-photo-year") ?? "";
  return {
    blob: await response.blob(),
    year: /^(?:19|20)\d{2}$/.test(year) ? Number(year) : null,
    bbox: (response.headers.get("x-photo-frame") ?? "").split(",").map(Number),
  };
}

export async function downloadSaleLandReport(saleId: string): Promise<void> {
  const { blob, filename } = await apiDownload(
    `/api/v1/sales/${encodeURIComponent(saleId)}/land-report?format=pdf`,
    { timeoutMs: LAND_REPORT_TIMEOUT_MS },
    `immojudis-plu-risques-${saleId}.pdf`,
  );
  downloadBlob(blob, filename);
}
