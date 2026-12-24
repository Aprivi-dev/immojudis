import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sale: vi.fn(), samples: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      select: () => ({
        eq: () =>
          table === "auction_sales"
            ? { maybeSingle: mocks.sale }
            : Promise.resolve({ data: [], error: null }),
        not: () => ({ order: () => ({ range: mocks.samples }) }),
      }),
    }),
  },
}));
vi.mock("@/lib/sale-passages.server", () => ({
  getSalePassages: async () => ({
    access: "full",
    timeline: [],
    previousPassages: [],
    summary: { previousPassageCount: 0, priceChangePct: null, postponementCount: 0 },
  }),
}));

import { getAudienceOutlook } from "./audience-outlook.server";

function sale(fees: string | null) {
  mocks.sale.mockResolvedValue({
    data: { status: "upcoming", starting_price_eur: 50_000, tribunal_code: "tj-1", fees },
    error: null,
  });
}

// L'échantillon réussi reste en mémoire du module : l'échec se teste avant lui.
describe("getAudienceOutlook : fourchette des frais des autres ventes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("ne lit pas l'échantillon quand l'annonce publie le montant", async () => {
    sale("5 263 euros");
    expect((await getAudienceOutlook("vente-1")).fees).toMatchObject({
      published: 5_263,
      observed: null,
    });
    expect(mocks.samples).not.toHaveBeenCalled();
  });

  it("rend le reste du bloc quand l'échantillon ne se lit pas, et le journalise", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    sale(null);
    mocks.samples.mockResolvedValue({ data: null, error: { code: "57014", message: "détail" } });
    expect((await getAudienceOutlook("vente-1")).fees.observed).toBeNull();
    expect(log.mock.calls[0][0]).toContain("57014");
    expect(log.mock.calls[0][0]).not.toContain("détail");
  });

  it("donne la fourchette des autres ventes quand le montant manque", async () => {
    sale(null);
    mocks.samples.mockResolvedValue({
      data: Array.from({ length: 6 }, (_, index) => ({
        id: `vente-${index + 1}`,
        tribunal_code: "tj-1",
        fees: "4 000 €",
      })),
      error: null,
    });
    expect((await getAudienceOutlook("vente-1")).fees.observed).toMatchObject({
      count: 5,
      median: 4_000,
      scope: "tribunal",
    });
  });
});
