import { describe, expect, it } from "vitest";
import { mergeSalesSearch } from "@/lib/search/search-url-state";
import { WHOLE_FRANCE_PATCH, activeFilterChips, hasGeographicFilter } from "./active-filter-chips";

describe("activeFilterChips", () => {
  it("returns nothing for an unfiltered search, whatever the sort or page", () => {
    expect(activeFilterChips({})).toEqual([]);
    expect(activeFilterChips({ sort: "price_asc", page: 3, limit: 12, map: true })).toEqual([]);
  });

  it("describes each active criterion in French", () => {
    const labels = activeFilterChips({
      city: "Lyon",
      maxPrice: 150_000,
      minSqft: 40,
      homeTypes: ["apartment"],
      dpeClasses: ["A", "B"],
      houseWithLand: true,
    }).map((chip) => chip.label);
    expect(labels).toEqual([
      "Lyon",
      "Appartement",
      "Mise à prix jusqu'à 150 k€",
      "Surface dès 40 m²",
      "DPE A/B",
      "Maison avec terrain",
    ]);
  });

  it("shows and removes the « visite dans les 7 jours » criterion", () => {
    const search = { visitSoon: true, city: "Lyon" };
    const chip = activeFilterChips(search).find((item) => item.key === "visitSoon")!;
    expect(chip.label).toBe("Visite dans les 7 jours");
    expect(mergeSalesSearch(search, chip.clear)).toMatchObject({ city: "Lyon" });
    expect(mergeSalesSearch(search, chip.clear).visitSoon).toBeUndefined();
  });

  it("shows and removes the « Pépites seulement » criterion, alone", () => {
    const search = { pepite: true, city: "Lyon" };
    const chip = activeFilterChips(search).find((item) => item.key === "pepite")!;
    expect(chip.label).toBe("Pépites seulement");
    const next = mergeSalesSearch(search, chip.clear);
    expect(next.pepite).toBeUndefined();
    expect(next.city).toBe("Lyon");
  });

  it("groups a min and a max under one removable chip", () => {
    const chips = activeFilterChips({ minPrice: 50_000, maxPrice: 100_000 });
    expect(chips).toHaveLength(1);
    expect(chips[0].label).toBe("Mise à prix 50 k€ à 100 k€");
    expect(chips[0].clear).toEqual({ minPrice: undefined, maxPrice: undefined });
  });

  it("removes only the chosen criterion", () => {
    const search = { city: "Lyon", maxPrice: 150_000, sort: "price_asc" as const };
    const priceChip = activeFilterChips(search).find((chip) => chip.key === "price")!;
    expect(mergeSalesSearch(search, priceChip.clear)).toMatchObject({
      city: "Lyon",
      sort: "price_asc",
      maxPrice: undefined,
    });
  });

  it("leaves the map-driven search when its chip is removed", () => {
    const chips = activeFilterChips({
      viewport: { north: 46, south: 45, east: 5, west: 4 },
      searchAsMove: true,
    });
    expect(chips.map((chip) => chip.label)).toEqual(["Zone de la carte"]);
    expect(chips[0].clear).toMatchObject({ viewport: undefined, searchAsMove: false });
  });
});

describe("puce retirée pendant la recherche par la carte", () => {
  const mapSearch = {
    viewport: { north: 46, south: 45, east: 5, west: 4 },
    searchAsMove: true,
    maxPrice: 150_000,
  };

  it.each([
    ["city", { city: "Lyon" }],
    ["department", { department: "69" }],
    ["query", { query: "Rhône" }],
    ["tribunal", { tribunal: "Lyon" }],
    ["around", { aroundAddress: "1 place Bellecour", aroundRadius: 5 }],
  ])("un lieu (%s) retiré quitte aussi la zone de la carte et coupe l'option", (key, place) => {
    const search = { ...mapSearch, ...place };
    const chip = activeFilterChips(search).find((item) => item.key === key)!;
    const next = mergeSalesSearch(search, chip.clear);
    expect(hasGeographicFilter(next)).toBe(false);
    expect(next.searchAsMove).toBe(false);
    expect(next.maxPrice).toBe(150_000);
  });

  it.each([
    ["price", {}],
    ["homeTypes", { homeTypes: ["house"] }],
    ["saleType", { saleType: "notary" as const }],
  ])("un critère qui n'est pas un lieu (%s) garde la zone et l'option", (key, criterion) => {
    const search = { ...mapSearch, city: "Lyon", ...criterion };
    const chip = activeFilterChips(search).find((item) => item.key === key)!;
    const next = mergeSalesSearch(search, chip.clear);
    expect(next).toMatchObject({
      city: "Lyon",
      viewport: mapSearch.viewport,
      searchAsMove: true,
    });
  });
});

describe("whole-France escape", () => {
  it("only offers itself when the search is limited to a place", () => {
    expect(hasGeographicFilter({ maxPrice: 100_000 })).toBe(false);
    expect(hasGeographicFilter({ department: "69" })).toBe(true);
    expect(hasGeographicFilter({ aroundAddress: "1 rue de la Paix" })).toBe(true);
  });

  it("drops the place and keeps every other criterion", () => {
    const search = {
      city: "Lyon",
      department: "69",
      maxPrice: 100_000,
      homeTypes: ["house"],
      viewport: { north: 46, south: 45, east: 5, west: 4 },
      searchAsMove: true,
    };
    const next = mergeSalesSearch(search, WHOLE_FRANCE_PATCH);
    expect(hasGeographicFilter(next)).toBe(false);
    expect(next).toMatchObject({ maxPrice: 100_000, homeTypes: ["house"], searchAsMove: false });
  });
});

describe("filtres « sous la fourchette » et « sans point à vérifier »", () => {
  it("ont chacun leur puce retirable, qui n'éteint qu'eux", () => {
    const chips = activeFilterChips({ belowRange: true, noPointsToVerify: true, city: "Pau" });
    expect(chips.map((chip) => chip.label)).toEqual([
      "Pau",
      "Mise à prix sous la fourchette des ventes comparables",
      "Sans point à vérifier",
    ]);
    const below = chips.find((chip) => chip.key === "belowRange")!;
    expect(
      mergeSalesSearch({ belowRange: true, noPointsToVerify: true }, below.clear),
    ).toMatchObject({ belowRange: undefined, noPointsToVerify: true });
  });
});
