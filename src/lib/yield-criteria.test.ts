import { expect, it } from "vitest";
import { estimateSaleGrossYieldPct } from "./geo";
import { OCCUPANCY_OPTIONS } from "./search/search-filters";
import { activeMinYield } from "./min-yield";
import { yieldOccupancyConflict } from "./yield-criteria";

it("prévient pour les seules occupations du filtre dont le rendement n'est jamais estimé", () => {
  const sale = { starting_price_eur: 80_000, department: "33", property_type: "apartment" };
  for (const { value } of OCCUPANCY_OPTIONS) {
    const estimated = estimateSaleGrossYieldPct({ ...sale, occupancy_status: value }, 50) != null;
    expect(yieldOccupancyConflict(6, value) == null, value).toBe(estimated);
    for (const none of [0, null, undefined]) {
      expect(yieldOccupancyConflict(none, value), value).toBeNull();
    }
  }
  expect(yieldOccupancyConflict(6, undefined)).toBeNull();
  expect(yieldOccupancyConflict(6, "free")).toBeNull();
});

it("un rendement minimal de 0 ne demande rien", () => {
  expect([0, null, undefined, 0.5].map(activeMinYield)).toEqual([null, null, null, 0.5]);
});
