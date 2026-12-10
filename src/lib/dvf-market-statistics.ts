import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import {
  DVF_STATISTICS_MIN_SALES,
  isDvfFallbackLevel,
  type DvfFallbackLevel,
} from "@/lib/dvf-fallback-scope";
import type { MarketPropertySegment } from "@/lib/market-estimation-engine";

type StatisticRow = Database["public"]["Tables"]["dvf_market_statistics"]["Row"];
type StatisticSegment = StatisticRow["segment"];

export type DvfMarketStatisticLocation = {
  code: string;
  name: string;
};

export type DvfMarketStatisticsFallback = {
  geographyLevel: DvfFallbackLevel;
  geographyCode: string;
  geographyLabel: string;
  salesCount: number;
  sourceUrl: string;
  sourceUpdatedAt: string | null;
  /** Seule valeur de prix : la source ne donne aucune dispersion, donc aucune fourchette (n° 50). */
  medianPricePerM2: number;
  qualityScore: number;
  qualityWarnings: string[];
};

export async function getDvfMarketStatisticsFallback(input: {
  location: DvfMarketStatisticLocation;
  segment: Exclude<MarketPropertySegment, "unsupported">;
  surfaceEstimated: boolean;
}): Promise<DvfMarketStatisticsFallback | null> {
  const statisticsSegment = segmentForStatistics(input.segment);
  if (!statisticsSegment) return null;

  const commune = await fetchStatistic("commune", input.location.code, statisticsSegment);
  const epciCode = commune ? commune.parent_code : await fetchCommuneEpciCode(input.location.code);
  const epci = epciCode ? await fetchStatistic("epci", epciCode, statisticsSegment) : null;
  const selected = selectStatisticScope({ commune, epci });
  if (!selected || !isRecentStatistic(selected)) return null;

  return buildDvfMarketStatisticsFallback({
    row: selected,
    sourceSegment: input.segment,
    surfaceEstimated: input.surfaceEstimated,
  });
}

/** La commune si elle a assez de ventes, sinon l'intercommunalité, sinon aucune (`dvf-fallback-scope.ts`). */
export function selectStatisticScope(input: {
  commune: StatisticRow | null;
  epci: StatisticRow | null;
}): StatisticRow | null {
  if (usable(input.commune)) return input.commune;
  if (usable(input.epci)) return input.epci;
  return null;
}

/**
 * La médiane agrégée seule, avec son échelle et son nombre de ventes. La source (statistiques DVF de
 * data.gouv.fr) ne publie ni quartile ni centile : aucune fourchette n'en est tirée, et aucune marge
 * fixe n'est appliquée autour de la médiane (n° 50).
 */
export function buildDvfMarketStatisticsFallback(input: {
  row: StatisticRow;
  sourceSegment: Exclude<MarketPropertySegment, "unsupported">;
  surfaceEstimated: boolean;
}): DvfMarketStatisticsFallback | null {
  const level = input.row.geography_level;
  const median = finitePositive(input.row.median_price_per_m2);
  if (!isDvfFallbackLevel(level) || !median || input.row.sales_count < DVF_STATISTICS_MIN_SALES) {
    return null;
  }

  const scopeScore = level === "commune" ? 42 : 32;
  const sampleScore = Math.min(12, Math.round(Math.log10(input.row.sales_count + 1) * 6));
  const qualityScore = Math.max(
    12,
    Math.min(54, scopeScore + sampleScore - (input.sourceSegment === "building" ? 8 : 0)),
  );
  const scopeLabel = level === "commune" ? "la commune" : "l’intercommunalité";
  const warnings = [
    `estimation indicative de repli fondée sur la médiane de ${input.row.sales_count} ventes à l’échelle de ${scopeLabel}`,
    "absence d’un échantillon suffisant de ventes détaillées autour du bien",
  ];
  if (input.sourceSegment === "building") {
    warnings.unshift(
      "référence résidentielle agrégée utilisée pour l’immeuble, sans ventilation détaillée des lots",
    );
  }
  if (input.surfaceEstimated) {
    warnings.unshift(
      "surface du bien estimée : la valeur qui en découle est d’autant plus incertaine",
    );
  }

  return {
    geographyLevel: level,
    geographyCode: input.row.geography_code,
    geographyLabel: input.row.geography_label,
    salesCount: input.row.sales_count,
    sourceUrl: input.row.source_url,
    sourceUpdatedAt: input.row.source_updated_at,
    medianPricePerM2: roundedPrice(median),
    qualityScore,
    qualityWarnings: warnings,
  };
}

async function fetchStatistic(
  geographyLevel: DvfFallbackLevel,
  geographyCode: string,
  segment: StatisticSegment,
): Promise<StatisticRow | null> {
  const { data, error } = await supabaseAdmin
    .from("dvf_market_statistics")
    .select("*")
    .eq("geography_level", geographyLevel)
    .eq("geography_code", geographyCode)
    .eq("segment", segment)
    .maybeSingle();
  if (error) {
    console.warn(`[dvf-stats] ${geographyLevel} ${geographyCode}: ${error.message}`);
    return null;
  }
  return data;
}

/**
 * Le code de l'intercommunalité d'une commune sans ligne pour le segment demandé : l'import n'écrit
 * aucune ligne pour un segment sans vente, mais toutes les lignes d'une commune portent le même
 * `parent_code` (même ligne de la source), donc une ligne d'un autre segment suffit.
 */
async function fetchCommuneEpciCode(communeCode: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("dvf_market_statistics")
    .select("parent_code")
    .eq("geography_level", "commune")
    .eq("geography_code", communeCode)
    .not("parent_code", "is", null)
    .limit(1)
    .maybeSingle();
  if (error) {
    console.warn(`[dvf-stats] commune ${communeCode} parent_code: ${error.message}`);
    return null;
  }
  return data?.parent_code ?? null;
}

function segmentForStatistics(
  segment: Exclude<MarketPropertySegment, "unsupported">,
): StatisticSegment | null {
  if (segment === "building") return "residential";
  if (segment === "land") return null;
  return segment;
}

function usable(row: StatisticRow | null): row is StatisticRow {
  return Boolean(
    row &&
    row.sales_count >= DVF_STATISTICS_MIN_SALES &&
    finitePositive(row.median_price_per_m2) != null,
  );
}

function isRecentStatistic(row: StatisticRow): boolean {
  if (!row.source_updated_at) return true;
  const updated = new Date(`${row.source_updated_at}T00:00:00Z`);
  if (Number.isNaN(updated.getTime())) return false;
  const ageMonths =
    (new Date().getUTCFullYear() - updated.getUTCFullYear()) * 12 +
    (new Date().getUTCMonth() - updated.getUTCMonth());
  return ageMonths <= 24;
}

function finitePositive(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

function roundedPrice(value: number): number {
  return Math.max(10, Math.round(value / 10) * 10);
}
