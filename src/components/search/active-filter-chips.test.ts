import { describe, expect, it } from "vitest";
import { mergeSalesSearch, salesSearchSignature } from "@/lib/search/search-url-state";
import {
  WHOLE_FRANCE_PATCH,
  activeFilterChips,
  hasGeographicFilter,
  placeChanged,
} from "./active-filter-chips";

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

  it("says the direction of the minimal market gap and removes it alone", () => {
    const search = { minMarketDiscount: 20, city: "Lyon" };
    const chip = activeFilterChips(search).find((item) => item.key === "minMarketDiscount")!;
    expect(chip.label).toBe("≥ 20 % sous la valeur estimée");
    const next = mergeSalesSearch(search, chip.clear);
    expect(next.minMarketDiscount).toBeUndefined();
    expect(next.city).toBe("Lyon");
  });

  it("dit que le rendement minimal écarte les biens occupés, et qu'il ne donne rien avec « Occupé »", () => {
    const chipFor = (occupancy?: string) =>
      activeFilterChips({ minYield: 6, occupancy }).find((item) => item.key === "minYield")!;
    expect(chipFor().label).toBe("Rendement brut à la mise à prix ≥ 6 %, hors biens occupés");
    expect(chipFor().conflict).toBeUndefined();
    expect(chipFor("rented").conflict).toBeUndefined();
    expect(chipFor("occupied").conflict).toContain(
      "le rendement d’un bien occupé n’est pas estimé",
    );
  });

  it("garde « Saint-Denis (93) » en une seule puce, et signale un autre département choisi", () => {
    const [chip, ...others] = activeFilterChips({ city: "Saint-Denis (93)" });
    expect(chip.label).toBe("Saint-Denis (93)");
    expect(others).toEqual([]);
    const department = activeFilterChips({ city: "Saint-Denis (93)", department: "75" })[1];
    expect(department.label).toBe("Département 75");
    expect(department.conflict).toContain("retirez l’un des deux critères");
  });

  it("groups a min and a max under one removable chip", () => {
    const chips = activeFilterChips({ minPrice: 50_000, maxPrice: 100_000 });
    expect(chips).toHaveLength(1);
    expect(chips[0].label).toBe("Mise à prix 50 k€ à 100 k€");
    expect(chips[0].clear).toEqual({ minPrice: undefined, maxPrice: undefined });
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
    expect(salesSearchSignature(next)).toBe(salesSearchSignature({ maxPrice: 150_000 }));
  });

  it.each([
    ["price", {}],
    ["homeTypes", { homeTypes: ["house"] }],
    ["saleType", { saleType: "notary" as const }],
  ])("un critère qui n'est pas un lieu (%s) garde la zone et l'option", (key, criterion) => {
    const search = { ...mapSearch, city: "Lyon", sort: "price_asc" as const, ...criterion };
    const chip = activeFilterChips(search).find((item) => item.key === key)!;
    const next = mergeSalesSearch(search, chip.clear);
    expect(activeFilterChips(next).map((item) => item.key)).not.toContain(key);
    expect(next).toMatchObject({
      city: "Lyon",
      sort: "price_asc",
      viewport: mapSearch.viewport,
      searchAsMove: true,
    });
  });

  it("sans l'option, retirer la ville efface aussi la zone de la carte", () => {
    const search = { city: "Lyon", viewport: mapSearch.viewport, maxPrice: 150_000 };
    const chip = activeFilterChips(search).find((item) => item.key === "city")!;
    expect(salesSearchSignature(mergeSalesSearch(search, chip.clear))).toBe(
      salesSearchSignature({ maxPrice: 150_000 }),
    );
  });
});

describe("placeChanged", () => {
  const around = { aroundAddress: "1 place Bellecour", aroundRadius: 5, maxPrice: 150_000 };

  it.each([
    ["une ville", {}, { city: "Lyon" }],
    ["un département", { department: "69" }, { department: "38" }],
    ["une recherche", { query: "Rhône" }, {}],
    ["un tribunal", {}, { tribunal: "Lyon" }],
    ["une adresse « autour de »", {}, { aroundAddress: "1 place Bellecour" }],
    ["le même nom passé de la ville à la recherche", { city: "Lyon" }, { query: "Lyon" }],
    ["le rayon d'un « autour de » déjà choisi", around, { ...around, aroundRadius: 20 }],
  ])("voit un changement de lieu : %s", (_, previous, next) => {
    expect(placeChanged(previous, next)).toBe(true);
  });

  it.each([
    ["un critère qui n'est pas un lieu", around, { ...around, maxPrice: 200_000 }],
    [
      "la zone de la carte",
      { city: "Lyon" },
      { city: "Lyon", viewport: { north: 46, south: 45, east: 5, west: 4 } },
    ],
    ["l'option de la carte", { city: "Lyon", searchAsMove: true }, { city: "Lyon" }],
    ["un rayon sans adresse", {}, { aroundRadius: 15 }],
    ["un rayon sans adresse modifié", { aroundRadius: 15 }, { aroundRadius: 20 }],
  ])("ne voit pas de changement de lieu : %s", (_, previous, next) => {
    expect(placeChanged(previous, next)).toBe(false);
  });
});

describe("whole-France escape", () => {
  it("only offers itself when the search is limited to a place", () => {
    expect(hasGeographicFilter({ maxPrice: 100_000 })).toBe(false);
    expect(hasGeographicFilter({ department: "69" })).toBe(true);
    expect(hasGeographicFilter({ aroundAddress: "1 rue de la Paix" })).toBe(true);
    expect(hasGeographicFilter({ viewport: { north: 46, south: 45, east: 5, west: 4 } })).toBe(
      true,
    );
    expect(hasGeographicFilter({ tribunal: "Lyon" })).toBe(true);
    expect(hasGeographicFilter({ aroundRadius: 15 })).toBe(false);
  });

  it("drops the place and keeps every other criterion", () => {
    const search = {
      city: "Lyon",
      department: "69",
      query: "Rhône",
      tribunal: "Lyon",
      aroundAddress: "1 place Bellecour",
      aroundRadius: 5,
      maxPrice: 100_000,
      homeTypes: ["house"],
      viewport: { north: 46, south: 45, east: 5, west: 4 },
      searchAsMove: true,
    };
    expect(salesSearchSignature(mergeSalesSearch(search, WHOLE_FRANCE_PATCH))).toBe(
      salesSearchSignature({ maxPrice: 100_000, homeTypes: ["house"] }),
    );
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
