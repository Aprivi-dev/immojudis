import "server-only";
import { claimCronLease, releaseCronLease } from "@/lib/cron-lease.server";
import { serverEnv } from "@/lib/env";
import { checkFloodControlPoint } from "@/lib/flood-control-point";
import { fetchLandBuildings } from "@/lib/land-planning/buildings-source";
import { buildLandReport, LAND_REPORT_VERSION } from "@/lib/land-report";
import { restoreLandReport } from "@/lib/land-report-compact";
import {
  emptyLandReport,
  LandReportStoreError,
  markLandSaleRead,
  postponeLandReport,
  readAwaitedSaleIds,
  readLandReportContext,
  readLandReportSchedules,
  readSaleIdsWithoutBuildings,
  readStoredLandReport,
  readStoredLandState,
  readUpcomingLandSales,
  readWithheldSaleIds,
  updateLandSummary,
  upsertLandReport,
  type LandReportContext,
  type LandReportSchedule,
  type StoredLandReportState,
  type UpcomingLandSale,
} from "@/lib/land-report-store.server";
import { isWrittenArea, totalSurface } from "@/lib/land-report-coherence";
import { isSameReference } from "@/lib/land-report-input";
import { nextLandReportCheck } from "@/lib/land-report-freshness";
import { buildLandSummary } from "@/lib/land-report-summary";
import { landGround } from "@/lib/land-report-summary-ground";
import type { LandReport } from "@/lib/land-report-types";
import { createStartPacer } from "@/lib/land-risks-provider";
import {
  isSameLandReport,
  landReportToKeep,
  needsBuildings,
  withBuildings,
} from "@/lib/sale-land-report.server";
import {
  assertSalePublicationVisible,
  SalePublicationUnavailableError,
} from "@/lib/sale-publication-guard";

/**
 * Prépare à l'avance le dossier du terrain des ventes à venir (table `auction_sale_land_reports`), depuis GitHub Actions
 * (`src/jobs/sale-land-report-runner.ts`) : Géorisques refuse les appels de Vercel.
 *
 *  - les ventes débloquées ou suivies d'abord, puis par urgence (`pickLandReportSales`) ;
 *  - au plus `DAILY_REPORTS` dossiers lus par 24 heures glissantes, ceux ouverts par un compte compris ;
 *  - au plus quatre appels par seconde, tous services confondus ; le premier 429 arrête la passe, et le dossier en cours
 *    n'est pas gardé ;
 *  - Géorisques ne répond pas comme prévu au point de contrôle, ou plus aucun risque n'est lisible : il n'est plus
 *    appelé, l'urbanisme continue, les risques restent « non vérifiés », et la passe réussit ;
 *  - une vente en échec est comptée et reportée, la passe continue ; trois de suite l'arrêtent ;
 *  - une vente exclue (`document_reading_exclusions`) est sautée, et son dossier déjà gardé est vidé ;
 *  - ensuite, un appel par dossier gardé sans bâtiments (`readMissingBuildings`), hors du plafond quotidien ;
 *  - ni le résultat ni les erreurs ne portent d'adresse, de parcelle ou d'URL : des codes et des comptes.
 */

export const DAILY_REPORTS = 100;
const DAY_MS = 86_400_000;
const MIN_INTERVAL_MS = 250;
/** Un règlement peut peser plusieurs dizaines de mégaoctets. */
const CALL_TIMEOUT_MS = 20_000;
/** Aucun dossier ne démarre après, et aucun appel après `CALLS_UNTIL_MS` : le bail dure 30 minutes. */
const START_UNTIL_MS = 25 * 60_000;
const CALLS_UNTIL_MS = 28 * 60_000;
const LEASE_SECONDS = 1_800;
/** Au bout de ce nombre de dossiers de suite sans rien d'une source, ou d'échecs, ce n'est plus un cas isolé. */
const MISSES_IN_A_ROW = 3;
/** Autant de refus sans un seul bâtiment lu : la requête elle-même est en cause, pas les ventes. */
const REFUSALS_BEFORE_ANY_READ = 20;
/** Un urbanisme plus ancien est relu, même si Géorisques ne répond toujours pas. */
const PLANNING_MAX_AGE_MS = 30 * DAY_MS;

type SaleLandReportBatchResult = {
  skipped: "off" | "busy" | null;
  /** Ventes à préparer ou à comparer au début de la passe. */
  pending: number;
  /** Dossiers gardés, dont `complete` lus sans aucune panne. */
  prepared: number;
  complete: number;
  /** Ventes modifiées dont le dossier reste valable : aucun appel. */
  unchanged: number;
  /** Ventes laissées telles quelles : retirées, ou à qui ne manquent que des risques illisibles. */
  left: number;
  /** Ventes exclues : dossiers vidés au début de la passe, et ventes à venir sautées. */
  emptied: number;
  withheld: number;
  /** Ce qui manquait aux dossiers gardés, par code. */
  failures: Record<string, number>;
  /** Ventes en échec, reportées : code de la base, ou nom de l'erreur imprévue. Jamais son message. */
  errors: Record<string, number>;
  /**
   * Dossiers gardés complétés de leurs bâtiments : `empty` n'en a aucun, `left` attend la prochaine passe. `stoppedBy` : la
   * boucle s'est arrêtée sur des pannes de suite, ou sur des refus sans aucune lecture.
   */
  buildings: {
    read: number;
    empty: number;
    failed: number;
    left: number;
    stoppedBy: "outages" | "refusals" | null;
  };
  /** Parcelles citées par les pièces des ventes lues : au cadastre ou non, et contenance écrite, par vente. */
  documentParcels: DocumentParcelCounts;
  /** Résumés écrits « à confirmer » parce que le terrain annoncé contredit la parcelle d'une pièce. */
  listedAreaDoubts: number;
  calls: number;
  /** Géorisques a été coupé pour cette passe. */
  risksSkipped: boolean;
  stoppedBy: "rate_limited" | "deadline" | "daily_limit" | null;
};

type SaleLandReportBatchOptions = {
  now?: () => Date;
  fetcher?: typeof fetch;
  pace?: () => Promise<void>;
};

export async function runSaleLandReportBatch(
  options: SaleLandReportBatchOptions = {},
): Promise<SaleLandReportBatchResult> {
  if (!serverEnv().saleLandReports.enabled) return emptyResult("off");
  const lease = await claimCronLease("sale-land-reports", LEASE_SECONDS);
  if (lease.kind === "busy") return emptyResult("busy");
  try {
    return await runPass(options);
  } finally {
    await releaseCronLease("sale-land-reports", lease.token);
  }
}

function emptyResult(skipped: SaleLandReportBatchResult["skipped"]): SaleLandReportBatchResult {
  return {
    skipped,
    pending: 0,
    prepared: 0,
    complete: 0,
    unchanged: 0,
    left: 0,
    emptied: 0,
    withheld: 0,
    failures: {},
    errors: {},
    buildings: { read: 0, empty: 0, failed: 0, left: 0, stoppedBy: null },
    documentParcels: { found: 0, absent: 0, areaMatches: 0, areaDiffers: 0 },
    listedAreaDoubts: 0,
    calls: 0,
    risksSkipped: false,
    stoppedBy: null,
  };
}

/**
 * Les ventes à préparer ou à comparer. Débloquées ou suivies d'abord ; puis jamais préparées, d'une autre version ou
 * modifiées ; puis les pannes à reprendre ; puis les dossiers de plus de trente jours ; l'audience la plus proche avant.
 * Une vente dont la préparation a échoué attend sa date, même modifiée : elle ne bloque pas les suivantes à chaque passe.
 */
export function pickLandReportSales(
  sales: readonly UpcomingLandSale[],
  schedules: ReadonlyMap<string, LandReportSchedule>,
  awaited: ReadonlySet<string>,
  now: Date,
): UpcomingLandSale[] {
  const rank = (sale: UpcomingLandSale): number | null => {
    const schedule = schedules.get(sale.id);
    if (schedule?.postponed && Date.parse(schedule.nextCheckAt) > now.getTime()) return null;
    if (!schedule || schedule.emptied || schedule.reportVersion !== LAND_REPORT_VERSION) return 0;
    if (sale.updatedAt && Date.parse(sale.updatedAt) > Date.parse(schedule.saleReadAt)) return 0;
    if (Date.parse(schedule.nextCheckAt) > now.getTime()) return null;
    return schedule.failureCount > 0 ? 1 : 2;
  };
  return sales
    .flatMap((sale) => {
      const reason = rank(sale);
      return reason === null ? [] : [{ sale, reason, awaited: awaited.has(sale.id) }];
    })
    .sort(
      (left, right) =>
        Number(right.awaited) - Number(left.awaited) ||
        left.reason - right.reason ||
        Date.parse(left.sale.saleDate) - Date.parse(right.sale.saleDate),
    )
    .map(({ sale }) => sale);
}

async function runPass({
  now = () => new Date(),
  fetcher = fetch,
  pace = createStartPacer(MIN_INTERVAL_MS),
}: SaleLandReportBatchOptions): Promise<SaleLandReportBatchResult> {
  const startedAt = now();
  const elapsed = () => now().getTime() - startedAt.getTime();
  const result = emptyResult(null);

  /** Plus aucun appel. Le plafond quotidien, lui, ne compte que les dossiers. */
  const isHalted = () => result.stoppedBy !== null && result.stoppedBy !== "daily_limit";
  const guardedFetch = (async (...request: Parameters<typeof fetch>) => {
    if (!isHalted() && elapsed() >= CALLS_UNTIL_MS) result.stoppedBy = "deadline";
    if (isHalted()) throw new Error("Land report pass stopped");
    result.calls += 1;
    const response = await fetcher(...request);
    if (response.status === 429) result.stoppedBy = "rate_limited";
    return response;
  }) as typeof fetch;
  const api = { fetcher: guardedFetch, pace, timeoutMs: CALL_TIMEOUT_MS };

  const [sales, schedules, awaited] = await Promise.all([
    readUpcomingLandSales(startedAt),
    readLandReportSchedules(),
    readAwaitedSaleIds(),
  ]);
  const gone = await readWithheldSaleIds(
    [...schedules].flatMap(([saleId, { emptied }]) => (emptied ? [] : [saleId])),
  );
  for (const saleId of gone) await emptyLandReport(saleId, startedAt);
  result.emptied = gone.size;

  const pending = pickLandReportSales(sales, schedules, awaited, startedAt);
  result.pending = pending.length;
  const dayAgo = startedAt.getTime() - DAY_MS;
  const alreadyRead = [...schedules.values()].filter(
    ({ attemptedAt }) => Date.parse(attemptedAt) > dayAgo,
  ).length;

  /** Dossiers commencés pendant la passe, gardés ou non : tous comptent dans le plafond quotidien. */
  let attempts = 0;
  let controlled = false;
  /** La passe s'est arrêtée au milieu d'un dossier. */
  let isReportDropped = false;
  const inARow = { planning: 0, risks: 0, errors: 0 };
  /** Lit les sources pour cette vente ; `null` : laissée telle quelle. */
  const build = async (
    saleId: string,
    context: LandReportContext,
    state: StoredLandReportState | null,
  ): Promise<LandReport | null> => {
    if (!controlled) {
      result.risksSkipped = (await checkFloodControlPoint(api)) !== null;
      controlled = true;
    }
    const onlyRisksMissing =
      state?.computedAt &&
      isSameLandReport(state, context) &&
      state.lastFailure === "risks_unavailable" &&
      now().getTime() - Date.parse(state.computedAt) < PLANNING_MAX_AGE_MS;
    if (onlyRisksMissing && result.risksSkipped) return null;
    attempts += 1;
    const report = onlyRisksMissing ? (await readStoredLandReport(saleId))?.report : null;
    if (report) {
      const built = await buildLandReport(context.input, api, {
        planning: async () => report.planning,
        rules: async () => report.rules,
      });
      // L'urbanisme repris garde sa date : c'est elle qui fixe la prochaine lecture complète.
      return { ...built, generatedAt: report.generatedAt, buildings: report.buildings };
    }
    return buildLandReport(
      context.input,
      api,
      result.risksSkipped ? { risks: () => Promise.reject(new Error("Géorisques coupé")) } : {},
    );
  };

  const prepare = async (sale: UpcomingLandSale): Promise<void> => {
    const context = await readLandReportContext(sale.id, now());
    if (!context) {
      result.left += 1;
      return;
    }
    if (context.withheld) {
      result.withheld += 1;
      return;
    }
    const state = await readStoredLandState(sale.id);
    const schedule = schedules.get(sale.id);
    const due = !schedule || Date.parse(schedule.nextCheckAt) <= startedAt.getTime();
    if (!due && isSameLandReport(state, context)) {
      if (state?.summaryKey && state.summaryKey !== context.summaryKey) {
        const stored = await readStoredLandReport(sale.id);
        if (stored?.report) {
          const report = restoreLandReport(stored.report);
          const summary = buildLandSummary(report, context.summary);
          await updateLandSummary(sale.id, context, summary, stored);
          countListedAreaDoubt(report, context);
        }
      }
      await markLandSaleRead(sale.id, context);
      result.unchanged += 1;
      return;
    }
    await assertVisible(sale.id);
    const read = await build(sale.id, context, state);
    // Un appel refusé par la passe elle-même n'est pas une panne de la source : ce dossier n'est pas gardé.
    if (result.stoppedBy) {
      isReportDropped = true;
      return;
    }
    if (!read) {
      result.left += 1;
      return;
    }
    // Ici, un arrêt ne coûte que les bâtiments : le dossier est gardé, et la passe s'arrête à la vente suivante.
    const built = await withBuildings(read, context, api);
    // Relu après le calcul : un compte a pu garder mieux entre-temps.
    const stored = await readStoredLandReport(sale.id);
    const { coverage, row } = landReportToKeep({ context, stored, built, now: now() });
    await upsertLandReport({ sale_id: sale.id, ...row });
    result.prepared += 1;
    countDocumentParcels(result.documentParcels, context, built);
    countListedAreaDoubt(built, context);
    if (row.last_failure) {
      result.failures[row.last_failure] = (result.failures[row.last_failure] ?? 0) + 1;
    } else {
      result.complete += 1;
    }
    inARow.planning = coverage.planning ? 0 : inARow.planning + 1;
    const risksRead = built.risks.checks.some(
      ({ status }) => status === "available" || status === "empty",
    );
    inARow.risks = coverage.risks || risksRead ? 0 : inARow.risks + 1;
    if (inARow.risks >= MISSES_IN_A_ROW) result.risksSkipped = true;
  };

  const countListedAreaDoubt = (report: LandReport, { summary }: LandReportContext): void => {
    if (landGround(report, summary).doubt === "listed_area") result.listedAreaDoubts += 1;
  };

  const countError = (error: unknown): void => {
    const code = errorCode(error);
    result.errors[code] = (result.errors[code] ?? 0) + 1;
  };

  const postpone = async (saleId: string): Promise<void> => {
    const failureCount = Math.min((schedules.get(saleId)?.failureCount ?? 0) + 1, 100);
    try {
      await postponeLandReport(saleId, {
        now: now(),
        nextCheckAt: nextLandReportCheck(now(), failureCount),
        failureCount,
      });
    } catch (error) {
      // La base refuse aussi cette écriture : l'échec de la vente est déjà compté.
      if (!(error instanceof LandReportStoreError)) throw error;
    }
  };

  /** Complète ce dossier gardé. `outage` : le service ne répond pas ; `refused` : rien de lisible pour cette vente. */
  const addBuildings = async (
    saleId: string,
  ): Promise<"read" | "empty" | "outage" | "refused" | null> => {
    const context = await readLandReportContext(saleId, now());
    if (!context || context.withheld) return null;
    const stored = await readStoredLandReport(saleId);
    if (!stored?.report || !isSameLandReport(stored, context)) return null;
    if (!needsBuildings(stored.report, context)) return null;
    await assertVisible(saleId);
    const { buildings, isOutage } = await fetchLandBuildings(stored.report.planning.parcels, api);
    if (!buildings) return isOutage ? "outage" : "refused";
    const report = { ...stored.report, buildings };
    const summary = buildLandSummary(restoreLandReport(report), context.summary);
    await updateLandSummary(saleId, context, summary, stored, report);
    return buildings.total ? "read" : "empty";
  };

  const readMissingBuildings = async (): Promise<void> => {
    const missing = await readSaleIdsWithoutBuildings(sales.map(({ id }) => id));
    const waiting = sales
      .filter(({ id }) => missing.has(id))
      .sort((left, right) => Date.parse(left.saleDate) - Date.parse(right.saleDate));
    result.buildings.left = waiting.length;
    let outages = 0;
    let refusals = 0;
    for (const { id } of waiting) {
      if (elapsed() >= START_UNTIL_MS) return;
      let outcome: Awaited<ReturnType<typeof addBuildings>>;
      try {
        outcome = await addBuildings(id);
      } catch (error) {
        if (error instanceof SalePublicationUnavailableError) outcome = null;
        else {
          countError(error);
          // Classes 22 et 23 : la base refuse la ligne de cette vente, elle n'est pas en panne.
          outcome = /^2[23]/.test(errorCode(error)) ? "refused" : "outage";
        }
      }
      if (isHalted()) return;
      result.buildings.left -= 1;
      if (outcome === "read" || outcome === "empty") result.buildings[outcome] += 1;
      else if (outcome) result.buildings.failed += 1;
      // Une vente toujours illisible, relue à chaque passe, ne prive pas les suivantes.
      if (outcome !== "refused") outages = outcome === "outage" ? outages + 1 : 0;
      if (outcome === "refused") refusals += 1;
      const { read, empty } = result.buildings;
      if (outages >= MISSES_IN_A_ROW) result.buildings.stoppedBy = "outages";
      else if (!read && !empty && refusals >= REFUSALS_BEFORE_ANY_READ)
        result.buildings.stoppedBy = "refusals";
      if (result.buildings.stoppedBy) return;
    }
  };

  for (const sale of pending) {
    if (elapsed() >= START_UNTIL_MS) result.stoppedBy = "deadline";
    else if (alreadyRead + attempts >= DAILY_REPORTS) result.stoppedBy = "daily_limit";
    if (result.stoppedBy) break;
    try {
      await prepare(sale);
      inARow.errors = 0;
    } catch (error) {
      if (error instanceof SalePublicationUnavailableError) {
        result.left += 1;
        continue;
      }
      // Une vente en échec ne bloque ni les suivantes ni la passe de demain.
      countError(error);
      inARow.errors += 1;
      await postpone(sale.id);
    }
    // Hors du `catch` : l'erreur d'origine, dont le message peut citer la vente, n'est pas transmise.
    if (inARow.errors >= MISSES_IN_A_ROW) {
      const codes = Object.keys(result.errors).join(", ");
      throw new Error(`Land reports stopped: errors in a row (${codes}) ${summaryOf(result)}`);
    }
    if (inARow.planning >= MISSES_IN_A_ROW) {
      throw new Error(`Land reports stopped: planning sources unavailable ${summaryOf(result)}`);
    }
  }
  if (isReportDropped && result.stoppedBy === "rate_limited" && result.prepared === 0) {
    throw new Error(`Land reports stopped: rate limited before any report ${summaryOf(result)}`);
  }
  if (!isHalted()) await readMissingBuildings();
  return result;
}

type DocumentParcelCounts = {
  found: number;
  absent: number;
  areaMatches: number;
  areaDiffers: number;
};

/** Contrôle permanent de la lecture des pièces : ce que le cadastre répond à leurs références. */
function countDocumentParcels(
  counts: DocumentParcelCounts,
  { document }: Pick<LandReportContext, "document">,
  { planning }: LandReport,
): void {
  if (!document) return;
  const cited = planning.parcels.filter(({ match }) => match !== "address_point");
  const found = document.parcels.flatMap(
    (parcel) => cited.find((candidate) => isSameReference(parcel, candidate)) ?? [],
  );
  counts.found += found.length;
  const { notFound = [], dismissed = [] } = planning.references;
  counts.absent += document.parcels.filter((parcel) =>
    [...notFound, ...dismissed].some(
      (missed) => missed.outcome === "absent" && isSameReference(parcel, missed),
    ),
  ).length;
  const total = found.length === document.parcels.length ? totalSurface(found) : null;
  if (!document.areaM2 || total === null) return;
  counts[isWrittenArea(document.areaM2, total) ? "areaMatches" : "areaDiffers"] += 1;
}

/** Le message de la base n'atteint pas le journal, et une lecture manquée n'arrête pas la passe. */
async function assertVisible(saleId: string): Promise<void> {
  try {
    await assertSalePublicationVisible(saleId);
  } catch (cause) {
    if (cause instanceof SalePublicationUnavailableError) throw cause;
    throw new LandReportStoreError("visibility read", cause);
  }
}

/** Le journal est public : un code ou un nom de classe, jamais un message, qui peut citer la vente. */
function errorCode(error: unknown): string {
  if (error instanceof LandReportStoreError) return error.code;
  return error instanceof Error && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "unknown";
}

function summaryOf({ prepared, calls }: SaleLandReportBatchResult): string {
  return `(prepared ${prepared}, calls ${calls})`;
}
