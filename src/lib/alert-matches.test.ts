import { describe, expect, it } from "vitest";
import { buildAlertMatchSnapshot, buildAlertMatchSummary } from "@/lib/alert-matches";
import { isDiscoveryAlertCompatible } from "@/lib/discovery-alerts";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { AuctionSale, UserAlert } from "@/lib/types";

function makeAlert(overrides: Partial<UserAlert> = {}): UserAlert {
  return {
    id: "alert-1",
    user_id: "user-1",
    name: "Bordeaux décoté",
    department: "33",
    city: "Bordeaux",
    property_type: "house",
    max_price_eur: 150_000,
    min_surface_m2: 70,
    occupancy_status: null,
    min_investment_score: 70,
    max_price_per_m2: 1_800,
    min_yield_pct: 8,
    min_market_discount_pct: 20,
    dpe_classes: ["B", "C"],
    require_house_with_land: true,
    alert_frequency: "daily",
    last_evaluated_at: null,
    last_match_count: 0,
    advanced_criteria: {},
    is_active: true,
    watched_zone_id: null,
    created_at: "2026-07-06T10:00:00.000Z",
    updated_at: "2026-07-06T10:00:00.000Z",
    ...overrides,
  };
}

describe("alert match snapshots", () => {
  it("rejects premium criteria after downgrade", () => {
    expect(isDiscoveryAlertCompatible(makeAlert())).toBe(false);
    const publicAlert = makeAlert({
      min_investment_score: null,
      min_yield_pct: null,
      min_market_discount_pct: null,
      dpe_classes: [],
      require_house_with_land: false,
      alert_frequency: "weekly",
    });
    expect(isDiscoveryAlertCompatible(publicAlert)).toBe(true);
    expect(isDiscoveryAlertCompatible({ ...publicAlert, alert_frequency: "daily" })).toBe(false);
    expect(isDiscoveryAlertCompatible({ ...publicAlert, alert_frequency: "instant" })).toBe(false);
    expect(
      isDiscoveryAlertCompatible({ ...publicAlert, advanced_criteria: { query: "secret" } }),
    ).toBe(false);
  });
  it("projects a free snapshot without premium or source fields", () => {
    const alert = makeAlert();
    const summary = buildAlertMatchSummary({
      alert,
      sale: EXAMPLE_SALE,
      reasons: [],
      marketDiscountPct: 45,
      matchedAt: "2026-09-09",
    });
    const snapshot = buildAlertMatchSnapshot({
      alert,
      sale: EXAMPLE_SALE,
      summary,
      discovery: true,
    });
    expect(snapshot).toEqual({
      audience: "discovery",
      alert: { id: alert.id, name: alert.name },
      sale: {
        id: EXAMPLE_SALE.id,
        title: "Vente immobilière",
        city: EXAMPLE_SALE.city,
        department: EXAMPLE_SALE.department,
        startingPriceEur: EXAMPLE_SALE.starting_price_eur,
        saleDate: EXAMPLE_SALE.sale_date,
      },
      match: {
        reasons: ["Critères publics correspondants"],
        marketDiscountPct: null,
        matchedAt: "2026-09-09",
      },
    });
  });

  it("n'enregistre ni rendement ni prix au m² pour un droit partiel", () => {
    const alert = makeAlert();
    const summary = buildAlertMatchSummary({
      alert,
      sale: EXAMPLE_SALE,
      reasons: [],
      marketDiscountPct: null,
      matchedAt: "2026-09-09",
    });
    // Bien libre en Gironde : la mention est la seule raison de taire le rendement.
    const vacant = { ...EXAMPLE_SALE, occupancy_status: "vacant", department: "33" };
    const read = (partial_rights: boolean) =>
      buildAlertMatchSnapshot({ alert, sale: { ...vacant, partial_rights }, summary }).sale;
    expect(read(true)).toMatchObject({ pricePerM2: null, grossYieldPct: null });
    expect(read(false)).toMatchObject({
      pricePerM2: expect.any(Number),
      grossYieldPct: expect.any(Number),
    });
  });

  it("builds a stable smart-alert match summary and snapshot", () => {
    const sale = {
      ...EXAMPLE_SALE,
      id: "sale-1",
      title: "Maison judiciaire",
      city: "Bordeaux",
      department: "33",
      property_type: "house",
      starting_price_eur: 120_000,
      app_surface_m2: 80,
      source_blocks: { dpe_classe: "C" },
      status: "active",
      updated_at: "2026-07-06T09:00:00.000Z",
      source_url: "https://example.test/vente",
      documents_rich: [
        {
          url: "https://example.test/cahier.pdf",
          label: "Cahier",
          type: "conditions",
          extraction_status: "completed",
        },
      ],
    };
    const alert = makeAlert();
    const summary = buildAlertMatchSummary({
      alert,
      sale,
      reasons: ["prix au m²", "rendement", "décote"],
      marketDiscountPct: 25.04,
      matchedAt: "2026-07-06T11:00:00.000Z",
    });
    const snapshot = buildAlertMatchSnapshot({ alert, sale, summary });

    expect(summary).toMatchObject({
      alertId: "alert-1",
      saleId: "sale-1",
      saleTitle: "Maison judiciaire",
      marketDiscountPct: 25,
      reasons: ["prix au m²", "rendement", "décote"],
    });
    expect(snapshot).toMatchObject({
      alert: {
        name: "Bordeaux décoté",
        criteria: {
          minMarketDiscountPct: 20,
          dpeClasses: ["B", "C"],
          requireHouseWithLand: true,
          watchedZoneId: null,
        },
      },
      sale: {
        id: "sale-1",
        pricePerM2: 1_500,
        dpe: "C",
        status: "active",
        documentCount: 1,
        updatedAt: "2026-07-06T09:00:00.000Z",
        sourceUrl: "https://example.test/vente",
      },
      match: {
        marketDiscountPct: 25,
      },
    });
  });

  it("dit la nature de la surface : une surface présumée n'a pas de prix au m² et ne passe pas pour une mesure", () => {
    const alert = makeAlert();
    const snapshotOf = (sale: AuctionSale) =>
      buildAlertMatchSnapshot({
        alert,
        sale,
        summary: buildAlertMatchSummary({
          alert,
          sale,
          reasons: [],
          marketDiscountPct: null,
          matchedAt: "2026-11-14T10:00:00.000Z",
        }),
      });
    const withoutSurface: AuctionSale = {
      ...EXAMPLE_SALE,
      app_surface_m2: null,
      habitable_surface_m2: null,
      carrez_surface_m2: null,
      starting_price_eur: 60_000,
    };
    // Studio sans surface publiée : 20 m² présumés, comme le flux de l'API (`surfaceKind`).
    expect(
      snapshotOf({ ...withoutSurface, property_type: "studio", title: "Studio" }),
    ).toMatchObject({
      sale: { surfaceM2: 20, surfaceKind: "estimated", pricePerM2: null },
    });
    expect(snapshotOf({ ...withoutSurface, app_surface_m2: 30 })).toMatchObject({
      sale: { surfaceM2: 30, surfaceKind: "recorded", pricePerM2: 2_000 },
    });
  });

  it("le résumé porte la surface et sa nature, pour la mention de l'e-mail sur le rendement", () => {
    const summaryOf = (sale: AuctionSale) =>
      buildAlertMatchSummary({
        alert: makeAlert(),
        sale,
        reasons: ["rendement"],
        matchedAt: "2026-11-15T10:00:00.000Z",
      });
    const withoutSurface: AuctionSale = {
      ...EXAMPLE_SALE,
      app_surface_m2: null,
      habitable_surface_m2: null,
      carrez_surface_m2: null,
    };
    expect(
      summaryOf({ ...withoutSurface, property_type: "studio", title: "Studio" }),
    ).toMatchObject({ surfaceM2: 20, surfaceKind: "estimated" });
    expect(summaryOf({ ...withoutSurface, app_surface_m2: 30 })).toMatchObject({
      surfaceM2: 30,
      surfaceKind: "recorded",
    });
  });
});
