import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database, Json } from "@/integrations/supabase/types";
import {
  getMarketEstimate,
  marketEstimateErrorCode,
  type MarketContext,
  type MarketEstimate,
  type MarketEstimateErrorCode,
  withoutAggregateFallbackRange,
} from "@/lib/market.server";
import { COMPARABLE_PERIOD_YEARS } from "@/lib/market-server/constants";
import {
  failedMarketContext,
  isMarketEstimateErrorCode,
  isTransientMarketEstimateFailure,
} from "@/lib/market-server/errors";
import {
  isUnservedAggregateFallback,
  NO_MARKET_PRICE_SENTENCE,
} from "@/lib/market-estimate-display";
import {
  PARTIAL_RIGHTS_KINDS_SELECT,
  partialRightKinds,
  partialRightsEstimateReason,
  type PartialRightKind,
} from "@/lib/partial-rights";
import { soldParcelReferences } from "@/lib/land-report-input";
import { getCadastralParcels } from "@/lib/property-report/repository";
import { isPastDueDate, saleDueDate } from "@/lib/sale-window";
import { assertPublicationVisibleSaleRow } from "@/lib/sale-publication-guard";
import {
  acceptsEnteredBuiltSurface,
  getMarketValuationSurfaces,
  validEnteredSurface,
} from "@/lib/surface";

type StoredEstimateRow = Database["public"]["Tables"]["auction_sale_market_estimates"]["Row"];
type StoredEstimateUpdate = Database["public"]["Tables"]["auction_sale_market_estimates"]["Update"];
type AuctionSaleRow = Database["public"]["Tables"]["auction_sales"]["Row"];

const SALE_INPUT_COLUMNS = [
  "id",
  "title",
  "address",
  "city",
  "postal_code",
  "property_type",
  "latitude",
  "longitude",
  "app_surface_m2",
  "habitable_surface_m2",
  "carrez_surface_m2",
  "land_surface_m2",
  "app_surface_kind",
  "surface_scope",
  "rooms_count",
  "bedrooms_count",
  "updated_at",
] as const;

// Littéral (et non `SALE_INPUT_COLUMNS.join(",")`) pour que le client type les lignes ;
// buildSaleValuationInput échoue à la compilation si une colonne de SALE_INPUT_COLUMNS manque ici.
export const SALE_INPUT_SELECT =
  `id,title,address,city,postal_code,property_type,latitude,longitude,app_surface_m2,habitable_surface_m2,carrez_surface_m2,land_surface_m2,app_surface_kind,surface_scope,rooms_count,bedrooms_count,updated_at,${PARTIAL_RIGHTS_KINDS_SELECT}` as const;

/** Les textes de l'annonce et la clé de ses parcelles enregistrées, où lire la référence de la parcelle vendue. */
const SOLD_PARCEL_SELECT =
  "source_url,source_description:raw_payload->>source_description,source_blocks:raw_payload->source_blocks";

/** Une ligne lue par `SALE_INPUT_SELECT` ; `property_rights_kinds` y est obligatoire (`null` : aucune mention lue). */
export type SaleValuationSource = Pick<AuctionSaleRow, (typeof SALE_INPUT_COLUMNS)[number]> & {
  property_rights_kinds: Json;
};

export type SaleValuationInput = {
  saleId: string;
  lat: number | null;
  lng: number | null;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  propertyType: string | null;
  surfaceKind: string | null;
  surfaceScope: string | null;
  surfaceM2: number | null;
  landSurfaceM2: number | null;
  roomsCount: number | null;
  surfaceEstimated: boolean;
  surfaceAssumption: string | null;
  surfaceUncertaintyPct: number | null;
  /** Droits partiels mentionnés par l'annonce ; absent (et non vide) quand il n'y en a pas. */
  partialRights?: PartialRightKind[];
};

export type SaleValuationPrecomputeResult = {
  scanned: number;
  claimed: number;
  ready: number;
  insufficientData: number;
  failed: number;
  errors: Array<{ saleId: string; error: string }>;
};

const storedEstimateSchema = z
  .object({
    source: z.string(),
    sampleSize: z.number().int().nonnegative(),
    qualityScore: z.number().min(0).max(100),
    estimatedValueEur: z.number().positive().nullable().optional(),
    medianPricePerM2: z.number().positive().nullable().optional(),
    actionable: z.boolean().optional(),
  })
  .passthrough();

const VALUATION_CONCURRENCY = 4;

/** Les ventes que la file d'estimation accepte (`enqueue_auction_sale_market_estimate`). */
const QUEUED_SALE_STATUSES = ["active", "upcoming"];

export function buildSaleValuationInput(sale: SaleValuationSource): SaleValuationInput {
  const surfaces = getMarketValuationSurfaces(sale);
  const partialRights = partialRightKinds(sale.property_rights_kinds);
  return {
    saleId: sale.id,
    lat: sale.latitude,
    lng: sale.longitude,
    address: sale.address,
    city: sale.city,
    postalCode: sale.postal_code,
    propertyType: sale.property_type,
    surfaceKind: surfaces.surfaceKind,
    surfaceScope: surfaces.surfaceScope,
    surfaceM2: surfaces.builtSurfaceM2,
    landSurfaceM2: surfaces.landSurfaceM2,
    roomsCount: sale.rooms_count,
    surfaceEstimated: surfaces.builtSurfaceEstimated,
    surfaceAssumption: surfaces.builtSurfaceAssumption,
    surfaceUncertaintyPct: surfaces.builtSurfaceUncertaintyPct,
    // Aucune clé sans droit partiel : l'empreinte des autres ventes reste celle déjà stockée. Une clé
    // vide la changerait, et toutes les estimations seraient à recalculer.
    ...(partialRights.length ? { partialRights } : {}),
  };
}

export function saleValuationFingerprint(input: SaleValuationInput): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export function marketContextFromStoredRow(
  row: StoredEstimateRow | null,
  expectedFingerprint?: string,
): MarketContext {
  const estimate = storedEstimate(row?.estimate ?? null);
  const computedAt = Date.parse(row?.computed_at ?? "");
  const sourceUpdatedAt = Date.parse(row?.source_updated_at ?? "");
  if (
    estimate &&
    (!Number.isFinite(computedAt) ||
      sourceUpdatedAt > computedAt ||
      (expectedFingerprint != null && row?.input_fingerprint !== expectedFingerprint))
  ) {
    return {
      ok: false,
      error:
        "Les caractéristiques ou hypothèses du bien ont changé, ou la date du calcul manque. Estimation à recalculer.",
      estimate: null,
      status: "queued",
      code: null,
      retryAfterSeconds: row ? retryAfterSeconds(row.next_refresh_at) : null,
      computedAt: row?.computed_at ?? null,
    };
  }
  if (
    estimate &&
    (isUnservedAggregateFallback(estimate) || estimate.comparableMode === "address_history")
  ) {
    // Ancien repli départemental ou trop peu fourni, ou valeur tirée d'un historique de parcelle sans
    // preuve : comme un calcul d'aujourd'hui sans médiane (`processClaimedValuations`), aucun prix de marché.
    return {
      ok: false,
      error: NO_MARKET_PRICE_SENTENCE,
      estimate: null,
      status: "insufficient_data",
      code: "NO_COMPARABLES",
      retryAfterSeconds: row ? retryAfterSeconds(row.next_refresh_at) : null,
      computedAt: row?.computed_at ?? null,
    };
  }
  if (estimate) {
    const refreshing = row?.status === "pending" || row?.status === "processing";
    return {
      ok: true,
      error: null,
      estimate,
      status: refreshing ? "refreshing" : "ready",
      code: null,
      retryAfterSeconds: refreshing ? retryAfterSeconds(row.next_refresh_at) : null,
      computedAt: row?.computed_at ?? null,
    };
  }

  if (!row) {
    return {
      ok: false,
      error: "Estimation pré-calculée en attente de préparation.",
      estimate: null,
      status: "queued",
      code: null,
      retryAfterSeconds: 60,
      computedAt: null,
    };
  }

  const preparing = row.status === "pending" || row.status === "processing";
  return {
    ok: false,
    error: preparing
      ? "Estimation en cours de préparation."
      : row.error_message || "Estimation pré-calculée indisponible.",
    estimate: null,
    status: preparing
      ? "queued"
      : row.status === "insufficient_data"
        ? "insufficient_data"
        : "failed",
    code: isMarketEstimateErrorCode(row.last_error_code) ? row.last_error_code : null,
    retryAfterSeconds: retryAfterSeconds(row.next_refresh_at),
    computedAt: row.computed_at,
  };
}

export async function getStoredSaleMarketContext(saleId: string): Promise<MarketContext> {
  return (await readStoredSaleMarket(saleId)).context;
}

/** L'estimation stockée d'une vente ; `past` : la vente est passée, il n'y a plus rien à calculer. */
async function readStoredSaleMarket(
  saleId: string,
): Promise<{ context: MarketContext; past: boolean }> {
  const { data: sale, error: saleError } = await supabaseAdmin
    .from("auction_sales")
    .select(
      `${SALE_INPUT_SELECT},status,sale_date,sale_venue_type,sale_procedure,raw_payload` as const,
    )
    .eq("id", saleId)
    .maybeSingle();
  if (saleError) throw saleError;
  assertPublicationVisibleSaleRow(sale);

  const past =
    !QUEUED_SALE_STATUSES.includes(sale.status ?? "") ||
    isPastDueDate(saleDueDate(sale as Parameters<typeof saleDueDate>[0]));

  // Dit tout de suite, sans attendre que l'estimation stockée (calculée avant la mention) soit refaite.
  const input = buildSaleValuationInput(sale);
  if (input.partialRights) {
    return {
      context: failedMarketContext(
        "PARTIAL_RIGHTS",
        partialRightsEstimateReason(input.partialRights),
      ),
      past,
    };
  }

  const { data, error } = await supabaseAdmin
    .from("auction_sale_market_estimates")
    .select("*")
    .eq("auction_sale_id", saleId)
    .maybeSingle();

  if (error) throw error;
  // L'annonce ne mentionne plus de droit partiel : l'ancien refus ne vaut plus, l'estimation est à calculer.
  const row =
    data?.last_error_code === "PARTIAL_RIGHTS"
      ? { ...data, status: "pending", last_error_code: null }
      : data;
  return { context: marketContextFromStoredRow(row, saleValuationFingerprint(input)), past };
}

export async function getPrecomputedMarketEstimate(saleId: string): Promise<MarketEstimate | null> {
  return (await getStoredSaleMarketContext(saleId)).estimate;
}

async function enqueueSaleValuation(
  saleId: string,
  {
    priority = 100,
    reason = "user_requested",
    now = new Date(),
  }: { priority?: number; reason?: string; now?: Date } = {},
): Promise<void> {
  const { error } = await supabaseAdmin.rpc("enqueue_auction_sale_market_estimate", {
    p_auction_sale_id: saleId,
    p_priority: priority,
    p_reason: reason,
    p_now: now.toISOString(),
  });
  if (error) throw error;
}

export async function refreshSaleValuationOnDemand(saleId: string): Promise<MarketContext> {
  const { context: existing, past } = await readStoredSaleMarket(saleId);
  // Droit partiel : un nouveau calcul donnerait le même refus.
  if (existing.estimate || existing.code === "PARTIAL_RIGHTS") return existing;
  if (past) {
    return {
      ...existing,
      error: "La vente est passée : son estimation n’est plus calculée.",
      status: "failed",
      salePast: true,
      retryAfterSeconds: null,
    };
  }

  const now = new Date();
  await enqueueSaleValuation(saleId, { now });
  await runSaleValuationPrecomputeForSale(saleId, now);
  return getStoredSaleMarketContext(saleId);
}

/**
 * Valeur de référence d'une vente calculée sur la surface que l'utilisateur a lue dans les pièces
 * (« Mon dossier »), quand l'annonce ne publie pas la surface bâtie. Rien n'est écrit : ni
 * l'estimation stockée de la vente (`auction_sale_market_estimates`), ni le journal des estimations
 * (`valuation_estimates`, pas d'audit), ni le catalogue. Cette valeur ne sert qu'au plafond de ce
 * compte. `null` : la vente publie déjà sa surface (ou c'est un terrain nu), ou la surface est hors
 * bornes.
 */
export async function estimateSaleValueWithEnteredSurface(
  saleId: string,
  enteredSurfaceM2: number,
): Promise<MarketContext | null> {
  const surface = validEnteredSurface(enteredSurfaceM2);
  if (surface == null) return null;
  const { data: sale, error } = await supabaseAdmin
    .from("auction_sales")
    .select(SALE_INPUT_SELECT)
    .eq("id", saleId)
    .maybeSingle();
  if (error) throw error;
  if (!sale || !acceptsEnteredBuiltSurface(sale)) return null;
  return getMarketEstimate({
    ...buildSaleValuationInput(sale),
    surfaceM2: surface,
    surfaceEstimated: false,
    surfaceAssumption: null,
    surfaceUncertaintyPct: null,
  });
}

export async function runSaleValuationPrecomputeBatch({
  limit = 75,
  now = new Date(),
}: {
  limit?: number;
  now?: Date;
} = {}): Promise<SaleValuationPrecomputeResult> {
  await releaseLiftedPartialRights(now);
  const batchLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const { data: claimedRows, error: claimError } = await supabaseAdmin.rpc(
    "claim_auction_sale_market_estimates",
    {
      p_limit: batchLimit,
      p_now: now.toISOString(),
      p_lease_seconds: 300,
    },
  );
  if (claimError) throw claimError;
  return processClaimedValuations(claimedRows ?? [], now);
}

/**
 * Les ventes refusées pour un droit partiel que l'annonce ne mentionne plus (texte corrigé, règle de
 * lecture corrigée) redeviennent dues tout de suite, au lieu d'attendre la fin des 7 jours (`retryAt`).
 */
async function releaseLiftedPartialRights(now: Date): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("auction_sale_market_estimates")
    .select(
      `auction_sale_id,sale:auction_sales!inner(status,${PARTIAL_RIGHTS_KINDS_SELECT})` as const,
    )
    .eq("last_error_code", "PARTIAL_RIGHTS")
    .gt("next_refresh_at", now.toISOString())
    .order("auction_sale_id")
    .limit(1000);
  if (error) {
    // Rien n'est levé cette fois ; le calcul des estimations dues, lui, continue.
    console.warn(`[valuation] refus pour droit partiel non relus (${error.code})`);
    return;
  }
  const lifted = (data ?? [])
    .filter(
      ({ sale }) =>
        QUEUED_SALE_STATUSES.includes(sale.status ?? "") &&
        !partialRightKinds(sale.property_rights_kinds).length,
    )
    .map((row) => row.auction_sale_id)
    // Une requête courte ; le reste au passage suivant.
    .slice(0, 100);
  if (!lifted.length) return;
  const { error: releaseError } = await supabaseAdmin
    .from("auction_sale_market_estimates")
    .update({ next_refresh_at: now.toISOString() })
    .in("auction_sale_id", lifted)
    // Un calcul commencé entre-temps a déjà effacé ce code : il n'est pas interrompu.
    .eq("last_error_code", "PARTIAL_RIGHTS");
  if (releaseError) throw releaseError;
}

async function runSaleValuationPrecomputeForSale(
  saleId: string,
  now = new Date(),
): Promise<SaleValuationPrecomputeResult> {
  const { data: claimedRows, error: claimError } = await supabaseAdmin.rpc(
    "claim_auction_sale_market_estimate",
    {
      p_auction_sale_id: saleId,
      p_now: now.toISOString(),
      p_lease_seconds: 90,
    },
  );
  if (claimError) throw claimError;
  return processClaimedValuations(claimedRows ?? [], now);
}

async function processClaimedValuations(
  claimedRows: StoredEstimateRow[],
  now: Date,
): Promise<SaleValuationPrecomputeResult> {
  if (!claimedRows.length) return emptyBatchResult();

  const saleIds = claimedRows.map((row) => row.auction_sale_id);
  const { data: sales, error: salesError } = await supabaseAdmin
    .from("auction_sales")
    .select(`${SALE_INPUT_SELECT},${SOLD_PARCEL_SELECT}` as const)
    .in("id", saleIds);
  if (salesError) throw salesError;

  const salesById = new Map((sales ?? []).map((sale) => [sale.id, sale]));
  const result = emptyBatchResult();
  result.scanned = claimedRows.length;
  result.claimed = claimedRows.length;

  await mapWithConcurrency(claimedRows, VALUATION_CONCURRENCY, async (row) => {
    const sale = salesById.get(row.auction_sale_id);
    if (!sale) {
      result.failed += 1;
      result.errors.push({ saleId: row.auction_sale_id, error: "Vente source introuvable." });
      return;
    }

    const attemptStartedAt = Date.now();
    const input = buildSaleValuationInput(sale);
    const fingerprint = saleValuationFingerprint(input);
    const { data: prepared, error: prepareError } = await supabaseAdmin
      .from("auction_sale_market_estimates")
      .update({
        input_fingerprint: fingerprint,
        source_updated_at: sale.updated_at,
        // Never attach the new input fingerprint to an estimate computed from old inputs.
        ...(row.input_fingerprint !== fingerprint ? { estimate: null, computed_at: null } : {}),
      })
      .eq("auction_sale_id", sale.id)
      .eq("status", "processing")
      .eq("input_fingerprint", row.input_fingerprint)
      .eq("attempt_count", row.attempt_count)
      .eq("last_started_at", row.last_started_at!)
      .select("auction_sale_id")
      .maybeSingle();

    if (prepareError) {
      result.failed += 1;
      result.errors.push({ saleId: sale.id, error: prepareError.message });
      return;
    }
    if (!prepared) {
      await recordValuationAttempt(row, {
        fingerprint,
        outcome: "superseded",
        latencyMs: Date.now() - attemptStartedAt,
        code: null,
        message: "Les caractéristiques du bien ont changé pendant la réservation.",
      });
      return;
    }

    try {
      // Hors de l'empreinte : ces références ne changent aucun prix, seulement l'historique affiché.
      const cadastralReferences = soldParcelReferences(
        {
          title: sale.title,
          surface_evidence: null,
          source_description: sale.source_description,
          source_blocks: jsonRecord(sale.source_blocks),
          source_blocks_by_source: null,
        },
        await getCadastralParcels(sale.source_url),
      );
      const context = await getMarketEstimate(
        { ...input, ...(cadastralReferences.length ? { cadastralReferences } : {}) },
        { userId: null, auctionSaleId: sale.id },
      );
      if (!context.estimate) {
        const code = context.code ?? "INTERNAL_ERROR";
        const transientFailure = isTransientMarketEstimateFailure(code);
        const outcome = transientFailure ? "failed" : "insufficient_data";
        const published = await publishStoredEstimateForClaim(sale.id, fingerprint, row, {
          status: outcome,
          input_fingerprint: fingerprint,
          source_updated_at: sale.updated_at,
          estimate: null,
          error_message: context.error || "Données insuffisantes pour produire une estimation.",
          last_error_code: code,
          last_finished_at: new Date().toISOString(),
          priority: retryPriority(code),
          refresh_reason: "automatic_retry",
          value_p10_eur: null,
          value_p50_eur: null,
          value_p90_eur: null,
          confidence_score: null,
          comparable_count: 0,
          actionable: false,
          next_refresh_at: retryAt(now, code).toISOString(),
        });
        if (published) {
          if (transientFailure) result.failed += 1;
          else result.insufficientData += 1;
          await recordValuationAttempt(row, {
            fingerprint,
            outcome,
            latencyMs: Date.now() - attemptStartedAt,
            code,
            message: context.error,
          });
        }
        return;
      }

      const estimate = context.estimate;
      if (!estimate.estimatedValueEur || estimate.estimatedValueEur <= 0) {
        const code: MarketEstimateErrorCode = "NO_COMPARABLES";
        const published = await publishStoredEstimateForClaim(sale.id, fingerprint, row, {
          status: "insufficient_data",
          input_fingerprint: fingerprint,
          source_updated_at: sale.updated_at,
          estimate: null,
          // Aucune médiane, ni des ventes comparables ni des statistiques agrégées : la fiche le dit
          // (n° 50). Le détail reste dans le journal des tentatives.
          error_message: NO_MARKET_PRICE_SENTENCE,
          last_error_code: code,
          last_finished_at: new Date().toISOString(),
          priority: retryPriority(code),
          refresh_reason: "automatic_retry",
          value_p10_eur: null,
          value_p50_eur: null,
          value_p90_eur: null,
          confidence_score: estimate.qualityScore,
          comparable_count: estimate.sampleSize,
          actionable: false,
          next_refresh_at: retryAt(now, code).toISOString(),
        });
        if (published) {
          result.insufficientData += 1;
          await recordValuationAttempt(row, {
            fingerprint,
            outcome: "insufficient_data",
            latencyMs: Date.now() - attemptStartedAt,
            code,
            message: estimate.qualityWarnings[0] ?? null,
            estimate,
          });
        }
        return;
      }

      const published = await publishStoredEstimateForClaim(sale.id, fingerprint, row, {
        status: "ready",
        input_fingerprint: fingerprint,
        source_updated_at: sale.updated_at,
        estimate: estimate as Json,
        error_message: null,
        last_error_code: null,
        last_finished_at: new Date().toISOString(),
        priority: 0,
        refresh_reason: "scheduled_refresh",
        engine_version: estimate.engineVersion ?? "v3",
        engine_kind: estimate.engineKind ?? "comparable_ensemble",
        model_version_id: estimate.modelVersionId ?? null,
        model_version: estimate.modelVersion ?? null,
        segment: estimate.segment ?? null,
        value_p10_eur: estimate.estimatedValueLowEur ?? null,
        value_p50_eur: estimate.estimatedValueEur ?? null,
        value_p90_eur: estimate.estimatedValueHighEur ?? null,
        confidence_score: estimate.qualityScore,
        comparable_count: estimate.sampleSize,
        actionable: estimate.actionable === true,
        computed_at: new Date().toISOString(),
        next_refresh_at: addMilliseconds(now, 7 * 24 * 60 * 60 * 1000).toISOString(),
      });
      if (published) {
        result.ready += 1;
        await recordValuationAttempt(row, {
          fingerprint,
          outcome: "ready",
          latencyMs: Date.now() - attemptStartedAt,
          code: null,
          message: null,
          estimate,
        });
      }
    } catch (error) {
      const message = errorMessage(error);
      const code = marketEstimateErrorCode(error);
      try {
        const published = await publishStoredEstimateForClaim(sale.id, fingerprint, row, {
          status: "failed",
          input_fingerprint: fingerprint,
          source_updated_at: sale.updated_at,
          error_message: message,
          last_error_code: code,
          last_finished_at: new Date().toISOString(),
          priority: retryPriority(code),
          refresh_reason: "automatic_retry",
          next_refresh_at: retryAt(now, code).toISOString(),
        });
        if (published) {
          await recordValuationAttempt(row, {
            fingerprint,
            outcome: "failed",
            latencyMs: Date.now() - attemptStartedAt,
            code,
            message,
          });
        }
        result.failed += 1;
        result.errors.push({ saleId: sale.id, error: message });
      } catch (publishError) {
        result.failed += 1;
        result.errors.push({ saleId: sale.id, error: errorMessage(publishError) });
      }
    }
  });

  return result;
}

export async function publishStoredEstimateForClaim(
  saleId: string,
  claimedFingerprint: string,
  claim: Pick<StoredEstimateRow, "attempt_count" | "last_started_at">,
  update: StoredEstimateUpdate,
): Promise<boolean> {
  if (!claim.last_started_at) return false;
  const { data, error } = await supabaseAdmin
    .from("auction_sale_market_estimates")
    .update(update)
    .eq("auction_sale_id", saleId)
    .eq("input_fingerprint", claimedFingerprint)
    .eq("status", "processing")
    .eq("attempt_count", claim.attempt_count)
    .eq("last_started_at", claim.last_started_at)
    .select("auction_sale_id")
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

function storedEstimate(value: Json | null): MarketEstimate | null {
  if (!value || Array.isArray(value) || typeof value !== "object") return null;
  const parsed = storedEstimateSchema.safeParse(value);
  if (!parsed.success) return null;
  return withProvenHistory(
    withComparablePeriod(withoutAggregateFallbackRange(parsed.data as MarketEstimate)),
  );
}

/** Un historique enregistré sans sa preuve peut être celui d'une parcelle voisine : il n'est pas servi. */
function withProvenHistory(estimate: MarketEstimate): MarketEstimate {
  return estimate.addressHistoryProven ? estimate : { ...estimate, addressHistory: [] };
}

/**
 * Le moteur « v3 » n'a jamais compté de vente plus ancienne que `COMPARABLE_PERIOD_YEARS`, mais il enregistrait les
 * six millésimes parcourus. Une vente passée n'est plus recalculée : la lecture corrige, sans rien écrire.
 */
function withComparablePeriod(estimate: MarketEstimate): MarketEstimate {
  return estimate.engineVersion === "v3" && estimate.yearsBack > COMPARABLE_PERIOD_YEARS
    ? { ...estimate, yearsBack: COMPARABLE_PERIOD_YEARS }
    : estimate;
}

function jsonRecord(value: Json | undefined): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function emptyBatchResult(): SaleValuationPrecomputeResult {
  return { scanned: 0, claimed: 0, ready: 0, insufficientData: 0, failed: 0, errors: [] };
}

function addMilliseconds(date: Date, milliseconds: number): Date {
  return new Date(date.getTime() + milliseconds);
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "Échec du calcul de l'estimation.";
  return message.slice(0, 500);
}

function retryAfterSeconds(nextRefreshAt: string): number {
  const remaining = Math.ceil((new Date(nextRefreshAt).getTime() - Date.now()) / 1_000);
  return Math.max(15, Math.min(86_400, Number.isFinite(remaining) ? remaining : 60));
}

function retryAt(now: Date, code: MarketEstimateErrorCode): Date {
  const delay = isTransientMarketEstimateFailure(code)
    ? 60 * 60 * 1_000
    : code === "INVALID_INPUT"
      ? 24 * 60 * 60 * 1_000
      : 7 * 24 * 60 * 60 * 1_000;
  return addMilliseconds(now, delay);
}

function retryPriority(code: MarketEstimateErrorCode): number {
  if (isTransientMarketEstimateFailure(code)) return 50;
  if (code === "NO_COMPARABLES") return 20;
  return 10;
}

async function recordValuationAttempt(
  row: StoredEstimateRow,
  input: {
    fingerprint: string;
    outcome: "ready" | "insufficient_data" | "failed" | "superseded";
    latencyMs: number;
    code: MarketEstimateErrorCode | null;
    message: string | null;
    estimate?: MarketEstimate;
  },
): Promise<void> {
  const estimate = input.estimate;
  const { error } = await supabaseAdmin.from("valuation_estimate_attempts").insert({
    auction_sale_id: row.auction_sale_id,
    attempt_number: row.attempt_count,
    request_source: row.refresh_reason,
    input_fingerprint: input.fingerprint,
    outcome: input.outcome,
    error_code: input.code,
    error_message: input.message?.slice(0, 500) ?? null,
    engine_kind: estimate?.engineKind ?? null,
    segment: estimate?.segment ?? null,
    comparable_count: estimate?.sampleSize ?? null,
    confidence_score: estimate?.qualityScore ?? null,
    actionable: estimate?.actionable ?? null,
    latency_ms: Math.max(0, input.latencyMs),
    details: {
      estimationLevel: estimate?.estimationLevel ?? null,
      source: estimate?.source ?? null,
      warnings: estimate?.qualityWarnings.slice(0, 8) ?? [],
    },
  });
  if (error) console.warn(`[valuation] tentative non journalisée: ${error.message}`);
}

async function mapWithConcurrency<T>(
  values: T[],
  concurrency: number,
  worker: (value: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      await worker(values[index]);
    }
  });
  await Promise.all(runners);
}
