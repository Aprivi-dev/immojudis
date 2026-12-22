import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sale: vi.fn(), preview: vi.fn(), review: vi.fn() }));
vi.mock("@/lib/queries", () => ({
  getSaleById: mocks.sale,
  getSalePreviewById: mocks.preview,
}));
vi.mock("@/lib/client-api/sale-analysis", () => ({ fetchSaleAiReviewProjections: mocks.review }));

import { fetchComparedSale } from "./compared-sale";

const held = {
  auction_sale_id: "a",
  field_key: "sale.starting_price_eur",
  review_state: "unresolved",
  citation_status: "not_required",
  is_publishable: false,
  source_name: null,
  source_url: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.sale.mockResolvedValue({ id: "a", starting_price_eur: 90_000 });
  mocks.review.mockResolvedValue({ projections: [held] });
});

describe("vente ajoutée depuis sa fiche", () => {
  it("passe par la relecture pour l'offre Analyse, comme sur sa carte", async () => {
    const sale = await fetchComparedSale("a", { signedIn: true, discovery: false });
    expect(sale).toMatchObject({ starting_price_eur: null, blocked: { price: true } });
  });

  it("garde ses valeurs quand la relecture ne se lit pas ou ne concerne pas l'offre", async () => {
    mocks.review.mockRejectedValueOnce(new Error("503"));
    const unread = await fetchComparedSale("a", { signedIn: true, discovery: false });
    expect(unread?.starting_price_eur).toBe(90_000);

    mocks.review.mockClear();
    const discovery = await fetchComparedSale("a", { signedIn: true, discovery: true });
    expect(discovery?.starting_price_eur).toBe(90_000);
    expect(mocks.review).not.toHaveBeenCalled();
  });
});
