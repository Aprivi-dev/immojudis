import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { NotFoundError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  door: vi.fn(),
  sale: vi.fn(),
  market: vi.fn(),
  reading: vi.fn(),
  review: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/entitlements.server", () => ({ readSaleThroughDoor: mocks.door }));
vi.mock("@/lib/property-report/repository", () => ({ getSale: mocks.sale }));
vi.mock("@/lib/sale-market-estimates", () => ({ getStoredSaleMarketContext: mocks.market }));
vi.mock("@/lib/document-reading.server", () => ({ getDocumentReadingState: mocks.reading }));
vi.mock("@/lib/ai-review-projections.server", () => ({ readAiReviewProjections: mocks.review }));

import { getSaleSheetContents } from "@/lib/sale-sheet-contents.server";

const auth = { userId: "u1" } as SupabaseAuthContext;
const sale = {
  id: "s1",
  title: "Appartement",
  property_type: "apartment",
  app_surface_m2: 61.5,
  habitable_surface_m2: 61.5,
  occupancy_status: "rented",
  document_count: 5,
  documents_rich: [
    { url: "https://pieces.test/cahier.pdf" },
    { url: "https://pieces.test/cahier.pdf" },
    { url: "https://pieces.test/pv.pdf" },
  ],
  media: [{ type: "image", url: "https://photos.test/salon-prive.jpg" }],
};

describe("getSaleSheetContents", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.door.mockResolvedValue({ id: "s1" });
    mocks.sale.mockResolvedValue(sale);
    mocks.market.mockResolvedValue({
      status: "ready",
      estimate: {
        actionable: true,
        estimatedValueEur: 234567,
        sampleSize: 17,
        medianPricePerM2: 3814,
        recentTransactions: [{ totalPrice: 198000 }],
      },
    });
    mocks.reading.mockResolvedValue({ status: "completed", partial: true });
    mocks.review.mockResolvedValue([]);
  });

  it("ne rend que des états et des nombres : aucune valeur réservée", async () => {
    const contents = await getSaleSheetContents(auth, "s1");
    // Égalité stricte : tout champ ajouté à la réponse doit repasser ici.
    expect(contents).toStrictEqual({
      surface: "published",
      occupancy: "published",
      pieceCount: 2,
      reading: "partial",
      estimate: "possible",
      references: "sales",
      photoCount: 1,
    });
    expect(JSON.stringify(contents)).not.toMatch(/61|234567|3814|17|198000|rented|https/);
  });

  it("vente absente de la vue gratuite : refusée avant toute lecture de service", async () => {
    mocks.door.mockRejectedValue(new NotFoundError("Vente introuvable."));
    await expect(getSaleSheetContents(auth, "s1")).rejects.toThrow("Vente introuvable.");
    expect(mocks.door).toHaveBeenCalledWith(auth, "s1", null, "id");
    for (const read of [mocks.sale, mocks.market, mocks.reading, mocks.review])
      expect(read).not.toHaveBeenCalled();
  });

  it("titre de la source contradictoire : le code du conflit, sans le titre", async () => {
    mocks.sale.mockResolvedValue({
      ...sale,
      property_type: "land",
      land_surface_m2: 800,
      source_blocks: { titre_detail: "Maison de ville" },
    });
    const contents = await getSaleSheetContents(auth, "s1");
    expect(contents).toMatchObject({ estimate: "conflict", references: null });
    expect(JSON.stringify(contents)).not.toContain("Maison");
  });

  it("surface et occupation bloquées par la relecture IA : en cours de vérification", async () => {
    mocks.review.mockResolvedValue(
      ["property.habitable_surface_m2", "property.occupancy_status"].map((field_key) => ({
        auction_sale_id: "s1",
        field_key,
        review_state: "unresolved",
        citation_status: "not_required",
        is_publishable: false,
        source_name: null,
        source_url: null,
      })),
    );
    expect(await getSaleSheetContents(auth, "s1")).toMatchObject({
      surface: "review",
      occupancy: "review",
      estimate: "review",
      references: null,
    });
  });
});
