import { describe, expect, it } from "vitest";
import {
  buildOutcomeGraphRefusal,
  ceilingPositionInForecastRange,
  roundProbabilityToFivePercent,
} from "@/lib/outcome-graph";

describe("buildOutcomeGraphRefusal", () => {
  it("n’invente aucune provenance lorsqu’un refus n’en possède pas", () => {
    const forecast = buildOutcomeGraphRefusal(
      {
        saleId: "00000000-0000-4000-8000-000000000001",
        startingPriceCents: 9_000_000,
        marketValueCents: 17_200_000,
      },
      "Échantillon vérifié insuffisant.",
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.generatedAt).toBeNull();
    expect(forecast.horizon).toBeNull();
    expect(forecast.modelVersion).toBeNull();
    expect(forecast.flow.heldProbability).toBeNull();
    expect(forecast.finalPrice).toBeNull();
  });
});

describe("roundProbabilityToFivePercent", () => {
  it("arrondit une probabilité au multiple de 5 % le plus proche, entre 0 et 1", () => {
    expect(roundProbabilityToFivePercent(0.73)).toBe(0.75);
    expect(roundProbabilityToFivePercent(0.72)).toBe(0.7);
    expect(roundProbabilityToFivePercent(-0.2)).toBe(0);
    expect(roundProbabilityToFivePercent(1.4)).toBe(1);
  });
});

describe("ceilingPositionInForecastRange", () => {
  const quantiles = { p10Cents: 12_600_000, p50Cents: 15_100_000, p90Cents: 18_800_000 };

  it.each([
    [5_000_000, "below_range"],
    [12_599_999, "below_range"],
    [12_600_000, "lower_half"],
    [14_000_000, "lower_half"],
    [15_099_999, "lower_half"],
    [15_100_000, "at_median"],
    [15_100_001, "upper_half"],
    [17_000_000, "upper_half"],
    [18_800_000, "upper_half"],
    [18_800_001, "above_range"],
    [40_000_000, "above_range"],
  ] as const)("situe un plafond de %s centimes : %s", (ceilingCents, position) => {
    expect(ceilingPositionInForecastRange(quantiles, ceilingCents)).toBe(position);
  });
});
