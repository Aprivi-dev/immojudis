import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));

import { listKeptFavoriteSales } from "./kept-favorite-sales.server";

const followed = {
  sale_id: "sale-1",
  bid_ceiling_eur: 120_000,
};
const row = {
  sale_id: "sale-1",
  postponed: true,
  city: "Villeneuve",
  department: "33",
  property_type: "house",
  app_surface_m2: 90,
  tribunal_name: null,
  starting_price_eur: 85_000,
  sale_date: "2026-10-01T12:00:00Z",
  lawyer_name: null,
};

describe("listKeptFavoriteSales", () => {
  beforeEach(() => mocks.rpc.mockReset());

  it("rend de quoi nommer la vente gardée, avec le plafond du compte", async () => {
    mocks.rpc.mockResolvedValue({ data: [row], error: null });

    expect(await listKeptFavoriteSales("user-1", [followed])).toEqual([
      {
        saleId: "sale-1",
        postponed: true,
        city: "Villeneuve",
        department: "33",
        propertyType: "house",
        surfaceM2: 90,
        tribunalName: null,
        startingPriceEur: 85_000,
        saleDate: "2026-10-01T12:00:00Z",
        lawyerName: null,
        bidCeilingEur: 120_000,
      },
    ]);
    expect(mocks.rpc).toHaveBeenCalledWith("list_kept_favorite_sales", { p_user_id: "user-1" });
  });

  it("ne lit rien quand le catalogue publie tous les favoris", async () => {
    expect(await listKeptFavoriteSales("user-1", [])).toEqual([]);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("ignore une vente que le catalogue publie de nouveau entre les deux lectures", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ ...row, sale_id: "sale-2" }], error: null });

    expect(await listKeptFavoriteSales("user-1", [followed])).toEqual([]);
  });

  it("garde la page lisible tant que la migration n'est pas appliquée, et lève toute autre erreur", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
    expect(await listKeptFavoriteSales("user-1", [followed])).toEqual([]);

    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "57014" } });
    await expect(listKeptFavoriteSales("user-1", [followed])).rejects.toEqual({ code: "57014" });
  });
});
