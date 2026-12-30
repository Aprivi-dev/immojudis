import { describe, expect, it } from "vitest";
import { countActiveSearchFilters } from "./active-search-filters";

describe("countActiveSearchFilters", () => {
  it("compte chaque critère actif", () => {
    expect(countActiveSearchFilters({ visitSoon: true })).toBe(1);
    expect(countActiveSearchFilters({ saleType: "notary" })).toBe(1);
    expect(countActiveSearchFilters({ pepite: true })).toBe(1);
    expect(countActiveSearchFilters({ belowRange: true })).toBe(1);
    expect(countActiveSearchFilters({ belowRange: true, noPointsToVerify: true })).toBe(2);
  });
});
