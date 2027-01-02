import "server-only";
import { NotFoundError } from "@/lib/api-errors";
import { buildLandReportOnce, LAND_REPORT_VERSION } from "@/lib/land-report";
import { currentBuildings } from "@/lib/land-planning/buildings";
import { fetchLandBuildings } from "@/lib/land-planning/buildings-source";
import {
  compactLandReport,
  jsonBytes,
  restoreLandReport,
  type StoredLandReport,
} from "@/lib/land-report-compact";
import {
  landReportCoverage,
  mergeLandReport,
  nextLandReportCheck,
  type LandReportCoverage,
} from "@/lib/land-report-freshness";
import {
  emptyLandReport,
  LandReportStoreError,
  readLandReportContext,
  readStoredLandReport,
  readStoredLandSummary,
  updateLandSummary,
  upsertLandReport,
  type LandReportContext,
  type LandReportInsert,
  type StoredLandReportState,
} from "@/lib/land-report-store.server";
import {
  buildLandSummary,
  type LandSummary,
  type LandSummaryResponse,
} from "@/lib/land-report-summary";
import { landGround } from "@/lib/land-report-summary-ground";
import type { LandProviderOptions, LandReport } from "@/lib/land-report-types";
import { asJson } from "@/lib/supabase-json";

/**
 * Dossier du terrain d'une vente : celui qui est gardé, sinon une lecture des sources, gardée à son tour.
 *
 * AUCUN DROIT N'EST CONTRÔLÉ ICI : la route vérifie d'abord le compte, l'offre ou le déblocage, et la visibilité de la vente.
 */

/** Cadastre ou urbanisme en panne : au-delà, l'ouverture du dossier relit les sources sans attendre la préparation. */
const PLANNING_RETRY_MS = 3_600_000;
/** Poids maximal d'un résumé gardé, en octets ; la table accepte 300 000, espaces ajoutés par `jsonb` compris. */
const MAX_SUMMARY_BYTES = 200_000;

/** Le dossier gardé est-il celui de cette vente, telle qu'elle est aujourd'hui, et dans une forme que le code connaît ? */
export function isSameLandReport(
  stored: Pick<StoredLandReportState, "inputKey" | "reportVersion"> | null,
  context: LandReportContext,
): boolean {
  return stored?.inputKey === context.inputKey && stored.reportVersion === LAND_REPORT_VERSION;
}

function isReady(
  stored: StoredLandReportState | null,
  context: LandReportContext,
  now: Date,
): boolean {
  if (!stored?.summaryKey || !isSameLandReport(stored, context)) return false;
  return (
    stored.planningOk ||
    context.summary.closed ||
    now.getTime() - Date.parse(stored.attemptedAt) < PLANNING_RETRY_MS
  );
}

/** Faut-il lire les bâtiments ? Vente à venir, parcelle retenue, et pas de lecture encore valable. */
export function needsBuildings(
  report: StoredLandReport,
  { summary }: Pick<LandReportContext, "summary">,
): boolean {
  return (
    !summary.closed &&
    landGround(report, summary).identified &&
    !currentBuildings(report.buildings, report.planning)
  );
}

/** Le dossier avec ses bâtiments ; en panne, il reste tel quel et la prochaine passe les lira. */
export async function withBuildings(
  report: LandReport,
  context: Pick<LandReportContext, "summary">,
  options: LandProviderOptions,
): Promise<LandReport> {
  if (!needsBuildings(report, context)) return report;
  const { buildings } = await fetchLandBuildings(report.planning.parcels, options);
  return buildings ? { ...report, buildings } : report;
}

type StoredLandReportRow = StoredLandReportState & { report: StoredLandReport | null };

type KeptLandReport = {
  report: LandReport;
  summary: LandSummary;
  /** Ce que cette lecture des sources a pu lire, avant toute reprise de l'ancien dossier. */
  coverage: LandReportCoverage;
  row: Omit<LandReportInsert, "sale_id">;
};

/** Ce qu'on montre et ce qu'on garde après une lecture des sources : une panne n'efface rien de ce qui était lu. */
export function landReportToKeep({
  context,
  stored,
  built,
  now,
}: {
  context: LandReportContext;
  stored: StoredLandReportRow | null;
  built: LandReport;
  now: Date;
}): KeptLandReport {
  const coverage = landReportCoverage(built);
  const same = stored && isSameLandReport(stored, context) ? stored : null;
  const attempt = {
    input_key: context.inputKey,
    report_version: LAND_REPORT_VERSION,
    attempted_at: now.toISOString(),
    sale_read_at: context.saleUpdatedAt,
  };

  const compact = compactLandReport(built);
  const kept = compact && (same?.report ? mergeLandReport(same.report, compact) : compact);
  const report = kept ? restoreLandReport(kept) : built;
  const summary = buildLandSummary(report, context.summary);

  if (!kept || jsonBytes(summary) > MAX_SUMMARY_BYTES) {
    return {
      report,
      summary,
      coverage,
      row: {
        ...attempt,
        failure_count: 0,
        last_failure: "too_large",
        next_check_at: nextLandReportCheck(now, 0).toISOString(),
        // Un dossier déjà gardé pour la même entrée le reste : ses colonnes ne sont pas écrites.
        ...(same?.report
          ? {}
          : {
              report: null,
              computed_at: null,
              summary: null,
              summary_key: null,
              planning_ok: false,
              risks_ok: false,
            }),
      },
    };
  }

  const failure = failureCode(coverage);
  const failureCount = failure ? Math.min((same?.failureCount ?? 0) + 1, 100) : 0;
  const keptCoverage = landReportCoverage(kept);
  return {
    report,
    summary,
    coverage,
    row: {
      ...attempt,
      report: asJson(kept),
      computed_at: kept.generatedAt,
      summary: asJson(summary),
      summary_key: context.summaryKey,
      planning_ok: keptCoverage.planning,
      risks_ok: keptCoverage.risks,
      failure_count: failureCount,
      last_failure: failure,
      next_check_at: nextLandReportCheck(
        // Pas `kept.generatedAt` : ce qu'une erreur définitive a fait garder serait relu à chaque passe.
        failure ? now : new Date(built.generatedAt),
        failureCount,
      ).toISOString(),
    },
  };
}

/** `risks_unavailable` : il ne manquait que les risques (`canRereadRisksOnly`). */
function failureCode({ planning, rules, risks }: LandReportCoverage): string | null {
  if (!planning) return "planning_unavailable";
  if (!rules) return "rules_unavailable";
  return risks ? null : "risks_unavailable";
}

/** Le dossier d'une vente, lu dans la table ou dans les sources. `spendQuota` est appelé avant toute lecture des sources. */
export async function openLandReport(
  saleId: string,
  { refresh, spendQuota }: { refresh: boolean; spendQuota: () => Promise<void> },
): Promise<{ report: LandReport; summary: LandSummary }> {
  const now = new Date();
  const context = await requireContext(saleId, now);
  if (context.withheld) {
    await withoutTable(emptyLandReport(saleId, now));
    throw new NotFoundError("Le dossier du terrain n’est pas affiché pour cette vente.");
  }
  const stored = refresh ? null : await withoutTable(readStoredLandReport(saleId));
  if (stored?.report && isReady(stored, context, now)) {
    const report = restoreLandReport(stored.report);
    return { report, summary: buildLandSummary(report, context.summary) };
  }
  await spendQuota();
  const built = await withBuildings(await buildLandReportOnce(context.input), context, {
    timeoutMs: 8_000,
  });
  // Relu après le calcul : la préparation ou un autre compte a pu garder mieux entre-temps.
  const latest = await withoutTable(readStoredLandReport(saleId));
  const { report, summary, row } = landReportToKeep({
    context,
    stored: latest ?? stored ?? null,
    built,
    now: new Date(),
  });
  // Sans cette lecture, écrire pourrait effacer un dossier meilleur.
  if (latest !== undefined) await withoutTable(upsertLandReport({ sale_id: saleId, ...row }));
  return { report, summary };
}

/** Le résumé déjà prêt d'une vente ; aucune source n'est jamais interrogée ici. */
export async function readLandSummary(saleId: string): Promise<LandSummaryResponse> {
  const now = new Date();
  const context = await requireContext(saleId, now);
  if (context.withheld) {
    await withoutTable(emptyLandReport(saleId, now));
    return { status: "absent", reason: "withheld" };
  }
  const notReady: LandSummaryResponse = context.summary.closed
    ? { status: "absent", reason: "closed" }
    : { status: "pending" };
  const stored = await withoutTable(readStoredLandSummary(saleId));
  if (!stored?.summary || !isReady(stored, context, now)) return notReady;
  if (stored.summaryKey === context.summaryKey) return { status: "ready", summary: stored.summary };

  // L'annonce ou les textes ont changé, pas la parcelle : le résumé est refait depuis le dossier gardé.
  const full = await withoutTable(readStoredLandReport(saleId));
  if (!full?.report || !isReady(full, context, now)) return notReady;
  const summary = buildLandSummary(restoreLandReport(full.report), context.summary);
  await withoutTable(updateLandSummary(saleId, context, summary, full));
  return { status: "ready", summary };
}

async function requireContext(saleId: string, now: Date): Promise<LandReportContext> {
  const context = await readLandReportContext(saleId, now);
  if (!context) throw new NotFoundError("Vente introuvable.");
  return context;
}

/** `undefined` : la table ne répond pas (absente, base chargée) ; le dossier se passe d'elle, le code est journalisé. */
async function withoutTable<T>(access: Promise<T>): Promise<T | undefined> {
  try {
    return await access;
  } catch (error) {
    if (!(error instanceof LandReportStoreError)) throw error;
    console.warn("Land report store unavailable", { message: error.message });
    return undefined;
  }
}
