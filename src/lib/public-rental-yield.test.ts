import { describe, expect, it, vi } from "vitest";
import type { RentReference } from "@/lib/rent-reference";
import type { AuctionSale } from "@/lib/types";

vi.mock("@/lib/mapbox", () => ({ getMapboxAccessToken: () => "public-test-token" }));

import { estimateSaleGrossYieldRange } from "@/lib/geo";
import {
  PUBLIC_YIELD_LABEL,
  PUBLIC_YIELD_NOT_SIGNIFICANT_NOTE,
  PUBLIC_YIELD_SIGNIFICANCE_MAX_PCT,
  publicRentalYield,
  publicRentalYieldFromRange,
  publicYieldText,
} from "./public-rental-yield";

/** Espaces insécables du format français remplacées par des espaces simples. */
const plain = (value: string | undefined) => (value ?? "").replace(/[\u202f\u00a0]/g, " ");

const SALE = {
  id: "sale-1",
  department: "33",
  property_type: "apartment",
  sale_venue_type: "tribunal",
  starting_price_eur: 100_000,
  app_surface_m2: 50,
} as unknown as AuctionSale;

const RELIABLE: RentReference = {
  rentPerM2: 15.9931,
  lowPerM2: 12.272,
  highPerM2: 20.8427,
  source: "anil_commune",
  reliability: "reliable",
  segment: "apt_all",
  communeCode: "33063",
  observations: 84_641,
  vintage: 2025,
  sourceUpdatedOn: "2025-12-11",
};

describe("rendement brut de la fiche publique (calculé par le serveur)", () => {
  it("écrit la valeur centrale et sa fourchette pour une référence fiable, la fourchette seule sinon", () => {
    expect(PUBLIC_YIELD_LABEL).toBe("Rendement brut à la mise à prix (charges comprises)");
    const range = { centralPct: 6, lowPct: 8, highPct: 4.5 };
    expect(plain(publicYieldText(range, "reliable") ?? undefined)).toBe(
      "6,0 % (de 4,5 % à 8,0 % selon la fourchette de loyer)",
    );
    expect(plain(publicYieldText(range, "indicative") ?? undefined)).toBe("entre 4,5 % et 8,0 %");
    const noBounds = { ...range, lowPct: null, highPct: null };
    expect(plain(publicYieldText(noBounds, "reliable") ?? undefined)).toBe("6,0 %");
    expect(publicYieldText(noBounds, "indicative")).toBeNull();
    const computed = estimateSaleGrossYieldRange(SALE, 50, RELIABLE)!;
    expect(publicRentalYield(SALE, RELIABLE, false)).toEqual({
      kind: "yield",
      text: publicYieldText(computed, "reliable"),
    });
    expect(publicRentalYield(SALE, RELIABLE, false)?.text).toMatch(
      /^\d+,\d % \(de \d+,\d % à \d+,\d % selon la fourchette de loyer\)$/,
    );
  });

  it("ne donne rien sans loyer ANIL, sans mise à prix, sans surface ni régime de frais connu", () => {
    expect(publicRentalYield(SALE, null, false)).toBeNull();
    expect(
      publicRentalYield(SALE, { ...RELIABLE, source: "department_estimate" }, false),
    ).toBeNull();
    expect(publicRentalYield({ ...SALE, starting_price_eur: null }, RELIABLE, false)).toBeNull();
    expect(publicRentalYield({ ...SALE, app_surface_m2: null }, RELIABLE, false)).toBeNull();
    expect(publicRentalYield({ ...SALE, sale_venue_type: "notary" }, RELIABLE, false)).toBeNull();
  });

  it("dit pourquoi à la place du rendement quand l'annonce mentionne un droit partiel", () => {
    const partial = { ...SALE, market_gap_band: "partial_rights" } as AuctionSale;
    expect(publicRentalYield(partial, RELIABLE, false)).toEqual({
      kind: "withheld",
      text: "non calculé, l’annonce mentionne une nue-propriété, un usufruit ou une quote-part",
    });
    // Rien à retenir quand aucun rendement ne s'afficherait.
    expect(publicRentalYield({ ...partial, starting_price_eur: null }, RELIABLE, false)).toBeNull();
    // Bande pas encore recalculée : la mention de l'annonce suffit. Illisible, aucun rendement.
    expect(publicRentalYield(SALE, RELIABLE, true)?.kind).toBe("withheld");
    expect(publicRentalYield({ ...SALE, starting_price_eur: null }, RELIABLE, true)).toBeNull();
    expect(publicRentalYield(SALE, RELIABLE, null)).toBeNull();
    expect(publicRentalYield(partial, RELIABLE, null)?.kind).toBe("withheld");
  });

  it("ne donne ni rendement ni loyer pour un bien occupé, occupé par son propriétaire ou squatté", () => {
    for (const occupancy_status of ["occupied", "owner_occupied", "squatted", "Bien occupé"]) {
      expect(
        publicRentalYield({ ...SALE, occupancy_status }, RELIABLE, false),
        occupancy_status,
      ).toBeNull();
      expect(
        publicRentalYield(
          { ...SALE, occupancy_status, starting_price_eur: 10_000 },
          RELIABLE,
          false,
        ),
        occupancy_status,
      ).toBeNull();
    }
    for (const occupancy_status of ["vacant", "rented", "unknown", null]) {
      expect(publicRentalYield({ ...SALE, occupancy_status }, RELIABLE, false)?.kind).toBe("yield");
    }
  });
});

describe("rendement à la mise à prix invraisemblable (P6)", () => {
  const INDICATIVE: RentReference = { ...RELIABLE, reliability: "indicative" };

  it("fixe le seuil à 15 %", () => {
    expect(PUBLIC_YIELD_SIGNIFICANCE_MAX_PCT).toBe(15);
  });

  it("dit que le prix final est souvent bien plus élevé, sans le promettre", () => {
    expect(PUBLIC_YIELD_NOT_SIGNIFICANT_NOTE).toBe(
      "Rendement non significatif à la mise à prix : le prix final est souvent bien plus élevé.",
    );
  });

  it("garde le rendement sous le seuil et au seuil exactement", () => {
    const below = { centralPct: 9, lowPct: 7, highPct: 14.9 };
    expect(publicRentalYieldFromRange(below, RELIABLE, 50)).toEqual({
      kind: "yield",
      text: "9,0 % (de 7,0 % à 14,9 % selon la fourchette de loyer)",
    });
    const atThreshold = { centralPct: 12, lowPct: 9, highPct: 15 };
    expect(publicRentalYieldFromRange(atThreshold, RELIABLE, 50)).toEqual({
      kind: "yield",
      text: "12,0 % (de 9,0 % à 15,0 % selon la fourchette de loyer)",
    });
    expect(publicRentalYieldFromRange(atThreshold, INDICATIVE, 50)).toEqual({
      kind: "yield",
      text: "entre 9,0 % et 15,0 %",
    });
    const centralOnly = { centralPct: 15, lowPct: null, highPct: null };
    expect(publicRentalYieldFromRange(centralOnly, RELIABLE, 50)?.kind).toBe("yield");
  });

  it("au-dessus du seuil, donne le loyer mensuel estimé, avec la même règle que le rendement", () => {
    const above = { centralPct: 12, lowPct: 9, highPct: 15.1 };
    const reliable = publicRentalYieldFromRange(above, RELIABLE, 50);
    expect(reliable?.kind).toBe("rent");
    // 50 m² × 15,99 €/m² = 800 € ; fourchette 613,6 € et 1 042,1 €, arrondis à la dizaine.
    expect(plain(reliable?.text)).toBe("800 € (de 610 € à 1 040 € selon la fourchette de loyer)");

    const indicative = publicRentalYieldFromRange(
      { centralPct: 60, lowPct: 41.5, highPct: 80.3 },
      INDICATIVE,
      50,
    );
    expect(indicative?.kind).toBe("rent");
    expect(plain(indicative?.text)).toBe("entre 610 € et 1 040 €");

    const noBounds = { ...RELIABLE, lowPerM2: null, highPerM2: null };
    const central = { centralPct: 40, lowPct: null, highPct: null };
    expect(plain(publicRentalYieldFromRange(central, noBounds, 50)?.text)).toBe("800 €");
  });

  it("remplace le rendement d'une mise à prix très basse par le loyer, calculé par le serveur", () => {
    const cheap = { ...SALE, starting_price_eur: 10_000 };
    expect(estimateSaleGrossYieldRange(cheap, 50, RELIABLE)!.highPct!).toBeGreaterThan(15);
    const result = publicRentalYield(cheap, RELIABLE, false);
    expect(result?.kind).toBe("rent");
    expect(plain(result?.text)).toBe("800 € (de 610 € à 1 040 € selon la fourchette de loyer)");
    expect(result?.text).not.toContain("%");
  });

  it("ne donne rien quand le loyer est indisponible", () => {
    const cheap = { ...SALE, starting_price_eur: 10_000 };
    expect(publicRentalYield(cheap, null, false)).toBeNull();
    expect(
      publicRentalYield(cheap, { ...RELIABLE, source: "department_estimate" }, false),
    ).toBeNull();
    expect(publicRentalYield({ ...cheap, app_surface_m2: null }, RELIABLE, false)).toBeNull();
    const indicativeNoBounds = { ...INDICATIVE, lowPerM2: null, highPerM2: null };
    expect(
      publicRentalYieldFromRange(
        { centralPct: 40, lowPct: null, highPct: null },
        indicativeNoBounds,
        50,
      ),
    ).toBeNull();
    expect(
      publicRentalYieldFromRange({ centralPct: 40, lowPct: 30, highPct: 50 }, INDICATIVE, 0),
    ).toBeNull();
  });
});
