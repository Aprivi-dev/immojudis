import { pricePerM2 } from "@/lib/geo";
import type { MarketEstimate } from "@/lib/market.server";
import { resolveMarketGap } from "@/lib/market-gap";
import {
  marketGapWithheldReason,
  type PARTIAL_RIGHTS_BAND,
  type PublicMarketGapBand,
} from "@/lib/market-gap-band";
import {
  isAggregateFallbackEstimate,
  isReliableMarketEstimate,
} from "@/lib/market-estimate-display";
import type { SaleSurface } from "@/lib/surface";

/**
 * What an account with the detailed estimate for this sale sees of the valuation (the offer, or the
 * unlock of this sale): a range and the gap with the starting price.
 */
export type ValuePreview = {
  available: boolean;
  lowEur: number | null;
  highEur: number | null;
  /**
   * Starting price below (positive) or above (negative) the median estimate, in %. `null` when
   * there is no gap to show, and also for an implausible gap (see `discountNotSignificant`).
   */
  discountPct: number | null;
  /**
   * The gap is outside the range where a percentage means something (`src/lib/market-gap.ts`): the
   * sale page shows no percentage but says the gap is unusual and lists what to check
   * (`MarketGapPlausibilityNotice`).
   */
  discountNotSignificant: boolean;
  /**
   * Starting price per m² of the estimate's reference surface, filled with the flag above (`null`
   * for a presumed surface). That surface is the one recorded on the sale page (built, or land for a
   * plot of land): the sale page lists this price first in `MarketGapPlausibilityNotice`.
   */
  startingPricePerM2: number | null;
  reliability: "forte" | "correcte" | "fragile" | null;
  /**
   * Why the gap is not given although the range is: the property is occupied, or its occupation is
   * unknown, so the comparison with the sales of vacant properties does not hold. The same rule as
   * the public band (`marketGapWithheldReason`). `null` for a property known to be vacant.
   */
  gapWithheld: "occupied" | "occupancy_unknown" | null;
};

const roundThousand = (value: number) => Math.round(value / 1000) * 1000;

/** Nature de la surface de référence de l'estimation, pour `pricePerM2` : présumée, terrain ou mesurée. */
function subjectSurfaceKind(estimate: MarketEstimate | null): SaleSurface["kind"] {
  if (estimate?.subjectSurfaceEstimated) return "estimated";
  return estimate?.surfaceBasis === "land" ? "land" : "recorded";
}

export function buildValuePreview(
  estimate: MarketEstimate | null,
  startingPrice: number | null,
  /** `occupancy_status` of the sale: the gap is only given for a property known to be vacant. */
  occupancyStatus: string | null | undefined,
): ValuePreview {
  const value = isReliableMarketEstimate(estimate) ? (estimate?.estimatedValueEur ?? null) : null;
  if (!value || value <= 0) {
    return {
      available: false,
      lowEur: null,
      highEur: null,
      discountPct: null,
      discountNotSignificant: false,
      startingPricePerM2: null,
      reliability: null,
      gapWithheld: null,
    };
  }
  const gapWithheld = marketGapWithheldReason(occupancyStatus);
  const gap = resolveMarketGap({
    estimatedValueEur: value,
    startingPriceEur: startingPrice,
    startingPricePerM2: pricePerM2(
      startingPrice,
      estimate?.subjectSurfaceM2,
      subjectSurfaceKind(estimate),
    ),
  });
  const low = estimate?.estimatedValueLowEur ?? value * 0.85;
  const high = estimate?.estimatedValueHighEur ?? value * 1.15;
  return {
    available: true,
    lowEur: roundThousand(Math.min(low, value)),
    highEur: roundThousand(Math.max(high, value)),
    // Occupied or unknown occupation: the range stays, the gap (a percentage or « non significatif »)
    // does not, as on the public sale page.
    discountPct: !gapWithheld && gap.status === "gap" ? gap.discountPct : null,
    discountNotSignificant: !gapWithheld && gap.status === "not_significant",
    startingPricePerM2:
      !gapWithheld && gap.status === "not_significant" ? gap.startingPricePerM2 : null,
    reliability: estimate?.qualityLabel ?? null,
    gapWithheld,
  };
}

/**
 * Answer of `/api/sales/[id]/value-preview`. `full`: the door opens `property.valueEstimate` for this
 * sale. `teaser`: any other signed-in account, without any value or gap figure: the qualitative band
 * of the public page (`get_public_sale_market_gap_band`, `MARKET_GAP_BAND_LABELS`) and how many
 * comparable sales the stored estimate rests on, within which radius.
 *
 * `full` has a `band` for one case only: the listing mentions partial rights, so the sale is not
 * estimated (`available: false`) and the page says why where the range would be.
 */
export type ValuePreviewResponse =
  | ({ access: "full"; band: typeof PARTIAL_RIGHTS_BAND | null } & ValuePreview)
  | {
      access: "teaser";
      band: PublicMarketGapBand | null;
      comparables: { count: number; radiusM: number } | null;
      /**
       * The sale has no estimate yet, as far as the server knows for sure. `false` in any doubt: the
       * band could not be read, or an estimate was attempted or stored without a band.
       */
      notEstimated: boolean;
    };

/**
 * Size and radius of the stored estimate's sample, `null` when either is missing. `null` as well for
 * a fallback on the aggregate DVF median: its count is the sales of a whole commune or
 * intercommunality, and its radius the last one searched without enough comparable sales.
 */
export function valuePreviewComparables(
  estimate: Pick<
    MarketEstimate,
    "sampleSize" | "radiusM" | "comparableMode" | "source" | "predictionInterval" | "marketCell"
  > | null,
): { count: number; radiusM: number } | null {
  if (isAggregateFallbackEstimate(estimate)) return null;
  const count = estimate?.sampleSize;
  const radiusM = estimate?.radiusM;
  if (typeof count !== "number" || !Number.isFinite(count)) return null;
  if (typeof radiusM !== "number" || !Number.isFinite(radiusM)) return null;
  return { count, radiusM };
}
