import { afterEach, describe, expect, it, vi } from "vitest";
import { computeAcquisitionCosts } from "./profitability";
import {
  estimateGrossYieldPct,
  estimateSaleGrossYieldPct,
  estimateSaleGrossYieldRange,
  geocodeAddress,
  geocodeAdministrativeArea,
  pricePerM2,
  salePricePerM2,
} from "./geo";
import { getSaleSurface } from "./surface";
import { defaultRentPerM2, rentReferenceFromAnilRow } from "./rent-reference";
vi.mock("@/lib/mapbox", () => ({ getMapboxAccessToken: () => "public-test-token" }));
afterEach(() => vi.unstubAllGlobals());
it("geocodes administrative areas without confusing them with streets", async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      features: [{ geometry: { coordinates: [-0.6, 44.8] }, properties: { name: "Gironde" } }],
    }),
  });
  vi.stubGlobal("fetch", fetchMock);
  expect(await geocodeAdministrativeArea("Gironde")).toMatchObject({ lat: 44.8, lng: -0.6 });
  const url = new URL(fetchMock.mock.calls[0][0]);
  expect(url.searchParams.get("types")).toBe("region,district");
  expect(url.searchParams.get("q")).toBe("Gironde");
});

describe("geocodeAddress", () => {
  const answer = (features: unknown[]) => ({ ok: true, json: async () => ({ features }) });
  const place = (coordinates: number[], properties: object) => ({
    geometry: { coordinates },
    properties,
  });

  it("trouve un lieu d'outre-mer", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(answer([place([-61.07, 14.6], { name: "Fort-de-France" })]));
    vi.stubGlobal("fetch", fetchMock);
    expect(await geocodeAddress("Fort-de-France")).toMatchObject({ lat: 14.6, lng: -61.07 });
    const params = new URL(fetchMock.mock.calls[0][0]).searchParams;
    expect(params.get("country")?.split(",")).toEqual(
      expect.arrayContaining(["fr", "gp", "mq", "gf", "re", "yt"]),
    );
    expect(params.has("bbox")).toBe(false);
  });

  it("écarte un point hors de France et une réponse trop incertaine du géocodeur de repli", async () => {
    const fallback = (score?: number) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          url.includes("mapbox")
            ? answer([place([-73.5, 45.5], { name: "Montréal" })])
            : answer([place([-0.58, 44.84], { label: "Bordeaux", score })]),
        ),
      );
    fallback(0.95);
    expect(await geocodeAddress("Bordeaux")).toEqual({ lat: 44.84, lng: -0.58, label: "Bordeaux" });
    for (const score of [0.3, undefined]) {
      fallback(score);
      expect(await geocodeAddress("zzzz")).toBeNull();
    }
  });
});

describe("estimateSaleGrossYieldPct", () => {
  const sale = { starting_price_eur: 100_000, department: "33", property_type: "apartment" };

  it("donne le rendement d'un logement, avec la référence de la vente ou le repère départemental", () => {
    expect(estimateSaleGrossYieldPct(sale, 50)).toBe(estimateGrossYieldPct(100_000, 50, "33"));
    expect(estimateSaleGrossYieldPct({ ...sale, property_type: null }, 50)).not.toBeNull();
  });

  it("codes anglais du pipeline : seuls house et apartment ont un rendement, unknown seulement avec une surface", () => {
    for (const property_type of ["house", "apartment"]) {
      expect(
        estimateSaleGrossYieldPct({ ...sale, property_type }, 50),
        property_type,
      ).not.toBeNull();
    }
    for (const property_type of ["mixed", "other", "land", "building", "commercial"]) {
      expect(estimateSaleGrossYieldPct({ ...sale, property_type }, 50), property_type).toBeNull();
    }
    for (const property_type of ["unknown", "", null]) {
      expect(estimateSaleGrossYieldPct({ ...sale, property_type }, 50)).not.toBeNull();
      expect(estimateSaleGrossYieldPct({ ...sale, property_type }, null)).toBeNull();
    }
  });

  it("ne donne aucun rendement à un bien qui n'est pas un logement", () => {
    for (const property_type of [
      "land",
      "parking",
      "garage",
      "local commercial",
      "bureau",
      "building",
    ]) {
      expect(estimateSaleGrossYieldPct({ ...sale, property_type }, 50), property_type).toBeNull();
      expect(
        estimateSaleGrossYieldPct({ ...sale, property_type }, 50, {
          rentPerM2: 20,
          source: "anil_commune",
          reliability: "reliable",
        }),
      ).toBeNull();
    }
  });
});

describe("bien occupé : pas de rendement estimé", () => {
  const sale = { starting_price_eur: 80_000, department: "33", property_type: "apartment" };

  it.each(["occupied", "owner_occupied", "squatted", "Bien occupé"])("%s : aucun", (status) => {
    expect(estimateSaleGrossYieldPct({ ...sale, occupancy_status: status }, 50)).toBeNull();
    expect(estimateSaleGrossYieldRange({ ...sale, occupancy_status: status }, 50)).toBeNull();
  });

  it.each(["rented", "loué", "vacant", "unknown", null])("%s : garde son rendement", (status) => {
    expect(estimateSaleGrossYieldPct({ ...sale, occupancy_status: status }, 50)).toBe(
      estimateGrossYieldPct(80_000, 50, "33"),
    );
  });
});

describe("estimateGrossYieldPct", () => {
  it("rapporte le loyer de référence au coût total d'acquisition, pas au prix + 10 %", () => {
    const total = computeAcquisitionCosts({ price: 100_000, department: "33" }).totalCost;
    const expected = ((50 * (defaultRentPerM2("33") as number) * 12) / total) * 100;
    expect(estimateGrossYieldPct(100_000, 50, "33")).toBeCloseTo(expected, 6);
    expect(estimateGrossYieldPct(100_000, 50, "Gironde")).toBeCloseTo(expected, 6);
  });

  it("n'invente aucun loyer pour un département sans référence", () => {
    expect(defaultRentPerM2("23")).toBeNull();
    expect(defaultRentPerM2("19")).toBeNull();
    expect(estimateGrossYieldPct(100_000, 50, "23")).toBeNull();
    expect(estimateGrossYieldPct(100_000, 50, null)).toBeNull();
  });

  it("utilise le loyer ANIL de la commune quand la vente en a un, même sans repère départemental", () => {
    const anil = rentReferenceFromAnilRow({
      commune_code: "23096",
      segment: "apt_all",
      rent_per_m2: 7.5,
      rent_low_per_m2: 6,
      rent_high_per_m2: 9,
      prediction_type: "maille",
      observations_commune: 3,
      r2_adj: 0.6,
      vintage: 2025,
      source_updated_on: "2025-12-11",
    });
    const total = computeAcquisitionCosts({ price: 100_000, department: "23" }).totalCost;

    expect(estimateGrossYieldPct(100_000, 50, "23", anil)).toBeCloseTo(
      ((50 * 7.5 * 12) / total) * 100,
      6,
    );
    // Sans référence ANIL, le repli départemental reste celui d'avant.
    expect(estimateGrossYieldPct(100_000, 50, "23", null)).toBeNull();
    expect(estimateGrossYieldPct(100_000, 50, "33", null)).toBe(
      estimateGrossYieldPct(100_000, 50, "33"),
    );
  });
});

describe("droit partiel : ni rendement, ni prix au m²", () => {
  const sale = { starting_price_eur: 100_000, department: "33", property_type: "apartment" };
  const surface = { value: 50, kind: "recorded" as const };

  it("tait les deux chiffres, et les garde quand aucune mention n'est lue", () => {
    expect(estimateSaleGrossYieldPct({ ...sale, partial_rights: true }, 50)).toBeNull();
    expect(salePricePerM2({ ...sale, partial_rights: true }, surface)).toBeNull();
    for (const partial_rights of [false, null, undefined]) {
      expect(estimateSaleGrossYieldPct({ ...sale, partial_rights }, 50)).not.toBeNull();
      expect(salePricePerM2({ ...sale, partial_rights }, surface)).toBe(2_000);
    }
  });

  it("laisse la fourchette à la fiche, qui écrit le motif à sa place", () => {
    expect(estimateSaleGrossYieldRange({ ...sale, partial_rights: true }, 50)).not.toBeNull();
  });
});

describe("estimateSaleGrossYieldRange", () => {
  const sale = { starting_price_eur: 100_000, department: "33", property_type: "apartment" };
  const anil = {
    rentPerM2: 15,
    lowPerM2: 10,
    highPerM2: 21,
    source: "anil_commune" as const,
    reliability: "reliable" as const,
  };

  it("donne le rendement central et celui des bornes du loyer, avec les mêmes frais", () => {
    const range = estimateSaleGrossYieldRange(sale, 50, anil)!;
    expect(range.centralPct).toBeCloseTo(estimateSaleGrossYieldPct(sale, 50, anil)!, 8);
    const total = computeAcquisitionCosts({ price: 100_000, department: "33" }).totalCost;
    expect(range.lowPct).toBeCloseTo(((50 * 10 * 12) / total) * 100, 8);
    expect(range.highPct).toBeCloseTo(((50 * 21 * 12) / total) * 100, 8);
    expect(range.lowPct!).toBeLessThan(range.centralPct);
    expect(range.highPct!).toBeGreaterThan(range.centralPct);
  });

  it("sans borne de loyer (repère départemental) : pas de fourchette", () => {
    const range = estimateSaleGrossYieldRange(sale, 50)!;
    expect(range).toMatchObject({ lowPct: null, highPct: null });
  });

  it("rend null quand le rendement central l'est (non-logement, surface ou prix absents)", () => {
    expect(estimateSaleGrossYieldRange({ ...sale, property_type: "land" }, 50, anil)).toBeNull();
    expect(estimateSaleGrossYieldRange(sale, null, anil)).toBeNull();
    expect(estimateSaleGrossYieldRange({ ...sale, starting_price_eur: 0 }, 50, anil)).toBeNull();
  });
});

describe("pricePerM2", () => {
  it("divise le prix par une surface mesurée ou par un terrain", () => {
    expect(pricePerM2(100_000, 50, "recorded")).toBe(2_000);
    expect(pricePerM2(100_000, 50, "land")).toBe(2_000);
  });

  it("refuse une surface estimée : un studio sans surface publiée n'a pas de prix au m²", () => {
    // 20 m² présumés (STUDIO_ESTIMATED_SURFACE_M2) : 100 000 / 20 = 5 000 €/m² serait inventé.
    const studio = { property_type: "studio", title: "Studio", starting_price_eur: 100_000 };
    const surface = getSaleSurface(studio);

    expect(surface).toMatchObject({ value: 20, kind: "estimated" });
    expect(pricePerM2(studio.starting_price_eur, surface.value, surface.kind)).toBeNull();
  });

  it("exige la nature de la surface : sans elle, ni compilation ni prix (D17)", () => {
    // Sans `kind`, les 20 m² présumés d'un studio donnaient 5 000 €/m² comme une mesure. La directive échoue au
    // typage (`tsc`) si l'appel à deux arguments redevient permis ; à l'exécution, il ne rend pas de prix.
    // @ts-expect-error -- `kind` est obligatoire.
    expect(pricePerM2(100_000, 20)).toBeNull();
    expect(pricePerM2(100_000, 20, undefined as never)).toBeNull();
    expect(pricePerM2(100_000, 20, null as never)).toBeNull();
    expect(pricePerM2(100_000, 20, "inconnue" as never)).toBeNull();
    // « none » : aucune surface, aucun prix, même si une valeur est donnée.
    expect(pricePerM2(100_000, 20, "none")).toBeNull();
  });

  it("renvoie null sans prix, sans surface ou avec une surface nulle", () => {
    expect(pricePerM2(null, 50, "recorded")).toBeNull();
    expect(pricePerM2(100_000, null, "recorded")).toBeNull();
    expect(pricePerM2(100_000, 0, "recorded")).toBeNull();
  });
});
