import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  review: vi.fn(async (): Promise<unknown[]> => []),
  rows: [] as unknown[],
  newDates: vi.fn(async () => new Map<string, string>()),
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const query = {
    select: (columns: string) => {
      mocks.select(columns);
      return query;
    },
    in: () => query,
    then: (resolve: (value: { data: unknown[]; error: null }) => void) =>
      resolve({ data: mocks.rows, error: null }),
  };
  return { supabaseAdmin: { from: () => query } };
});

vi.mock("@/lib/postponed-sale.server", () => ({ readPostponedNewDates: mocks.newDates }));
vi.mock("@/lib/ai-review-projections.server", () => ({ readAiReviewProjections: mocks.review }));

import {
  buildCanonicalComparisonSnapshot,
  buildSaleAnalysisSummary,
  saleAnalysisSetInputSchema,
  saleAnalysisSetUpdateSchema,
  type SaleAnalysisItem,
} from "@/lib/sale-analysis-sets";

function makeItem(overrides: Partial<SaleAnalysisItem> = {}): SaleAnalysisItem {
  return {
    id: "item-1",
    analysis_set_id: "set-1",
    user_id: "user-1",
    sale_id: "7d335032-e935-4550-9347-ed22b0f63449",
    item_order: 0,
    decision_status: "watching",
    user_max_bid_eur: 120_000,
    target_yield_pct: 8,
    expected_margin_pct: 15,
    notes: null,
    created_at: "2026-07-06T10:00:00.000Z",
    updated_at: "2026-07-06T10:00:00.000Z",
    sale: {
      id: "7d335032-e935-4550-9347-ed22b0f63449",
      title: "Maison judiciaire",
      city: "Bordeaux",
      department: "33",
      startingPriceEur: 100_000,
      saleDate: "2026-08-01T09:00:00.000Z",
      withdrawn: false,
      status: null,
      investmentScore: 80,
    },
    ...overrides,
  };
}

describe("sale analysis sets", () => {
  it("validates multi-property analysis boundaries", () => {
    expect(() =>
      saleAnalysisSetInputSchema.parse({
        name: "Analyse vide",
        items: [],
      }),
    ).toThrow();

    expect(() =>
      saleAnalysisSetInputSchema.parse({
        name: "Analyse trop large",
        items: Array.from({ length: 13 }, (_, index) => ({
          saleId: `7d335032-e935-4550-9347-ed22b0f634${String(index).padStart(2, "0")}`,
        })),
      }),
    ).toThrow();

    expect(
      saleAnalysisSetInputSchema.parse({
        name: "Analyse Bordeaux",
        items: [
          {
            saleId: "7d335032-e935-4550-9347-ed22b0f63449",
            decisionStatus: "shortlisted",
            userMaxBidEur: 120_000,
          },
        ],
      }),
    ).toMatchObject({
      analysisKind: "comparison",
      items: [
        {
          decisionStatus: "shortlisted",
          userMaxBidEur: 120_000,
        },
      ],
    });
  });

  it("leaves omitted fields out of an update instead of resetting them to their defaults", () => {
    expect(saleAnalysisSetUpdateSchema.parse({ name: "Analyse renommée" })).toEqual({
      name: "Analyse renommée",
    });
  });

  it("builds a useful aggregate summary", () => {
    const summary = buildSaleAnalysisSummary([
      makeItem(),
      makeItem({
        id: "item-2",
        sale_id: "0d335032-e935-4550-9347-ed22b0f63440",
        user_max_bid_eur: 90_000,
        sale: {
          id: "0d335032-e935-4550-9347-ed22b0f63440",
          title: "Appartement judiciaire",
          city: "Nantes",
          department: "44",
          startingPriceEur: 80_000,
          saleDate: "2026-07-10T09:00:00.000Z",
          closesAt: "2026-07-20T09:00:00.000Z",
          withdrawn: false,
          status: null,
          investmentScore: 70,
        },
      }),
    ]);

    expect(summary).toEqual({
      itemCount: 2,
      totalStartingPriceEur: 180_000,
      pricedItemCount: 2,
      totalUserMaxBidEur: 210_000,
      userMaxBidCount: 2,
      averageInvestmentScore: 75,
      scoredItemCount: 2,
      earliestDue: { date: "2026-07-20T09:00:00.000Z", closing: true },
      cities: ["Bordeaux", "Nantes"],
    });
  });

  it("keeps the time zone of the first deadline and sorts deadlines by instant", () => {
    const { sale } = makeItem();
    const overseas = {
      saleDate: "2027-01-10T14:00:00Z",
      closesAt: "2027-01-14T20:00:00-04:00",
      timeZone: "America/Martinique",
    };
    const summary = buildSaleAnalysisSummary([
      makeItem({ sale: { ...sale!, saleDate: "2027-01-14T23:30:00Z" } }),
      makeItem({ sale: { ...sale!, ...overseas } }),
      makeItem({ sale: { ...sale!, saleDate: "2027-01-15T09:00:00Z" } }),
    ]);
    expect(summary.earliestDue).toEqual({ date: "2027-01-14T23:30:00Z", closing: false });
    expect(
      buildSaleAnalysisSummary([makeItem({ sale: { ...sale!, ...overseas } })]).earliestDue,
    ).toEqual({ date: overseas.closesAt, closing: true, timeZone: overseas.timeZone });
  });

  it("leaves out dates that no longer hold, and the prices of withdrawn sales", () => {
    const sale = makeItem().sale!;
    const withdrawn = { ...sale, withdrawn: true, status: "Annonce retirée du catalogue" };
    const postponed = { ...sale, status: "Vente reportée · nouvelle date à confirmer" };
    const open = { ...sale, saleDate: "2026-09-01T09:00:00.000Z" };
    const summarize = (...sales: (typeof sale)[]) =>
      buildSaleAnalysisSummary(sales.map((entry) => makeItem({ sale: entry })));

    expect(summarize(withdrawn, postponed, open)).toMatchObject({
      itemCount: 3,
      pricedItemCount: 2,
      totalStartingPriceEur: 200_000,
      earliestDue: { date: open.saleDate },
    });
    expect(summarize(withdrawn)).toMatchObject({ totalStartingPriceEur: null, earliestDue: null });
  });

  it("counts the items behind the bid ceilings and the average score", () => {
    const { sale } = makeItem();
    const summary = buildSaleAnalysisSummary([
      makeItem({ id: "a" }),
      makeItem({ id: "b", user_max_bid_eur: null }),
      makeItem({ id: "c", user_max_bid_eur: null, sale: { ...sale!, investmentScore: null } }),
    ]);
    expect(summary).toMatchObject({ itemCount: 3, userMaxBidCount: 1, scoredItemCount: 2 });
  });

  it("counts the priced items, so a partial starting-price total is not taken for a full one", () => {
    const base = makeItem();
    const withPrice = (id: string, startingPriceEur: number | null) =>
      makeItem({
        id,
        sale: base.sale ? { ...base.sale, startingPriceEur } : base.sale,
      });

    const partial = buildSaleAnalysisSummary([
      withPrice("a", 100_000),
      withPrice("b", null),
      withPrice("c", 0),
      makeItem({ id: "d", sale: null }),
    ]);
    expect(partial.itemCount).toBe(4);
    expect(partial.pricedItemCount).toBe(1);
    expect(partial.totalStartingPriceEur).toBe(100_000);

    const none = buildSaleAnalysisSummary([withPrice("a", null), withPrice("b", 0)]);
    expect(none.pricedItemCount).toBe(0);
    expect(none.totalStartingPriceEur).toBeNull();
  });

  it("keeps the occupation and the closing date in the canonical comparison snapshot", async () => {
    const saleId = "7d335032-e935-4550-9347-ed22b0f63449";
    mocks.rows = [
      {
        id: saleId,
        city: "Bordeaux",
        department: "33",
        property_type: "apartment",
        sale_venue_type: "notary",
        sale_date: "2026-11-12T09:00:00.000Z",
        sale_procedure: {
          sale_window: {
            opens_at: "2026-11-12T09:00:00.000Z",
            closes_at: "2026-11-19T17:00:00.000Z",
          },
        },
        starting_price_eur: 60_000,
        app_surface_m2: 40,
        app_surface_kind: "habitable",
        occupancy_status: "occupé",
        rooms_count: 2,
        bedrooms_count: 1,
        bathrooms_count: 1,
        status: "upcoming",
        raw_payload: {},
        property_rights_kinds: ["usufruct"],
      },
    ];

    const snapshot = await buildCanonicalComparisonSnapshot([
      { saleId, decisionStatus: "watching" },
    ]);

    expect(String(mocks.select.mock.calls.at(-1)?.[0]).split(",")).toEqual(
      expect.arrayContaining([
        "occupancy_status",
        "property_rights_kinds:raw_payload->property_rights->kinds",
      ]),
    );
    expect(snapshot.items[0]).toMatchObject({
      partialRights: true,
      id: saleId,
      occupancy: "occupé",
      closesAt: "2026-11-19T17:00:00.000Z",
    });
  });

  it("ne rend pas à la sauvegarde ni au lien une valeur que la relecture retient", async () => {
    const saleId = "7d335032-e935-4550-9347-ed22b0f63449";
    const held = (field_key: string) => ({
      auction_sale_id: saleId,
      field_key,
      review_state: "unresolved",
      citation_status: "not_required",
      is_publishable: false,
      source_name: null,
      source_url: null,
    });
    mocks.rows = [
      {
        id: saleId,
        city: "Bordeaux",
        department: "33",
        property_type: "apartment",
        sale_venue_type: "tribunal",
        sale_date: "2026-11-12T09:00:00.000Z",
        sale_procedure: null,
        starting_price_eur: 60_000,
        app_surface_m2: 40,
        app_surface_kind: "habitable",
        occupancy_status: "vacant",
        rooms_count: 2,
        bedrooms_count: 1,
        bathrooms_count: 1,
        status: "postponed",
        raw_payload: {},
      },
    ];
    mocks.newDates.mockResolvedValue(new Map([[saleId, "2027-03-12T08:30:00Z"]]));
    const selection = [{ saleId, decisionStatus: "watching" as const }];
    // Sans champ retenu, la nouvelle date est enregistrée.
    expect((await buildCanonicalComparisonSnapshot(selection)).items[0].postponedNewDate).toBe(
      "2027-03-12T08:30:00Z",
    );
    mocks.review.mockResolvedValueOnce([held("sale.starting_price_eur"), held("sale.sale_date")]);

    const snapshot = await buildCanonicalComparisonSnapshot([
      { saleId, decisionStatus: "watching" },
    ]);

    expect(snapshot.items[0]).not.toHaveProperty("postponedNewDate");
    expect(snapshot.items[0]).toMatchObject({
      startingPriceEur: null,
      saleDate: null,
      surfaceM2: 40,
      postponed: true,
      withheld: ["price", "date"],
    });
    // Sans ces colonnes, la relecture croirait les surfaces relues périmées et les retiendrait.
    expect(String(mocks.select.mock.calls.at(-1)?.[0]).split(",")).toEqual(
      expect.arrayContaining(["habitable_surface_m2", "carrez_surface_m2", "land_surface_m2"]),
    );
  });
});
