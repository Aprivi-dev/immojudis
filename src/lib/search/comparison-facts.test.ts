import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), row: vi.fn(), select: vi.fn() }));
vi.mock("@/integrations/supabase/lazy", () => ({
  getSupabase: async () => ({
    rpc: mocks.rpc,
    from: (view: string) => {
      mocks.from(view);
      const query = {
        select: (columns: string) => (mocks.select(columns), query),
        eq: () => query,
        maybeSingle: mocks.row,
      };
      return query;
    },
  }),
}));

import { fetchComparedVisits } from "./compared-visits";
import { fetchComparedDetails, fetchComparedMarketBand } from "./comparison-facts";

beforeEach(() => vi.resetAllMocks());

describe("faits lus à l'ouverture du comparateur", () => {
  it("distingue une vente retirée (réponse sans ligne) d'une panne", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: [], error: null });
    await expect(fetchComparedDetails("a")).resolves.toBeNull();

    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "500" } });
    await expect(fetchComparedDetails("a")).rejects.toMatchObject({ code: "500" });

    const row = { has_visit_dates: true, document_count: 4 };
    mocks.rpc.mockResolvedValueOnce({ data: [row], error: null });
    await expect(fetchComparedDetails("a")).resolves.toEqual({
      hasVisitDates: true,
      documentCount: 4,
    });
  });

  it("distingue l'absence de repère du marché d'une panne", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: "under", error: null });
    await expect(fetchComparedMarketBand("a")).resolves.toBe("under");
    mocks.rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(fetchComparedMarketBand("a")).resolves.toBeNull();
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "500" } });
    await expect(fetchComparedMarketBand("a")).rejects.toMatchObject({ code: "500" });
  });

  it("lit les visites dans la vue de l'offre du compte", async () => {
    mocks.row.mockResolvedValue({
      data: { id: "a", visit_dates: ["2027-01-02 14:00"] },
      error: null,
    });
    await expect(fetchComparedVisits("a", { discovery: true })).resolves.toEqual([
      "2 janvier 2027 · 14 h 00",
    ]);
    mocks.row.mockResolvedValueOnce({
      data: {
        id: "a",
        visit_dates: ["2027-01-08T06:00:00+00:00"],
        sale_procedure: { sale_timezone: "Indian/Reunion" },
      },
      error: null,
    });
    await expect(fetchComparedVisits("a", { discovery: false })).resolves.toEqual([
      "8 janvier 2027 à 10 h 00",
    ]);
    expect(mocks.select).toHaveBeenLastCalledWith(expect.stringContaining("sale_procedure"));
    expect(mocks.from.mock.calls).toEqual([["v_auction_sales_discovery"], ["v_auction_sales_app"]]);
  });
});
