import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  client: vi.fn(),
  newDates: vi.fn(async () => new Map()),
}));

vi.mock("next/cache", () => ({
  // Pas de cache de données hors Next.js : chaque appel atteint la base simulée.
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));
vi.mock("@/lib/supabase-public.server", () => ({
  createPublicSupabaseClient: mocks.client,
}));
vi.mock("@/lib/postponed-sale.server", () => ({ readPostponedNewDates: mocks.newDates }));

import {
  TRIBUNAL_SALES_REVALIDATE_SECONDS,
  mapTribunalSaleRows,
  tryLoadTribunalSales,
} from "./tribunal-pages.server";
import { TRIBUNAL_PAGE_LISTED_SALES } from "./tribunal-pages";

const ROW = {
  id: "00000000-0000-4000-8000-000000000001",
  city: "Bobigny",
  department: "93",
  property_type: "apartment",
  sale_date: "2026-11-10T13:00:00Z",
  starting_price_eur: "40500",
  surface_m2: 52.5,
  status: "upcoming",
  // Sans doublon, chaque vente est seule dans son groupe d'adresses sources.
  source_group: "00000000-0000-4000-8000-000000000001",
};

describe("mapTribunalSaleRows", () => {
  it("rend des ventes au tribunal, avec les nombres lus même quand PostgREST les envoie en chaîne", () => {
    expect(mapTribunalSaleRows([ROW])).toEqual([
      {
        id: ROW.id,
        city: "Bobigny",
        propertyType: "apartment",
        saleDate: "2026-11-10T13:00:00Z",
        startingPriceEur: 40_500,
        surfaceM2: 52.5,
        venueType: "tribunal",
        status: "scheduled",
      },
    ]);
  });

  it("marque les ventes reportées et celles au statut inconnu, sans les présenter comme à venir", () => {
    // Un identifiant par ligne : une même identité ne compte qu'une fois (voir « doublons »).
    const sales = mapTribunalSaleRows(
      ["postponed", "unknown", null, "", "upcoming"].map((status, index) => ({
        ...ROW,
        id: `00000000-0000-4000-8000-00000000010${index}`,
        source_group: `00000000-0000-4000-8000-00000000010${index}`,
        status,
      })),
    );
    expect(sales.map((sale) => sale.status)).toEqual([
      "postponed",
      "unknown",
      "unknown",
      "unknown",
      "scheduled",
    ]);
  });

  it("laisse vide ce que la base ne renseigne pas, sans inventer de zéro", () => {
    const [sale] = mapTribunalSaleRows([
      { ...ROW, starting_price_eur: null, surface_m2: "", sale_date: null, city: null },
    ]);
    expect(sale).toMatchObject({
      startingPriceEur: null,
      surfaceM2: null,
      saleDate: null,
      city: null,
    });
  });

  it("ne laisse sortir aucun champ privé, adresses sources comprises", () => {
    const [sale] = mapTribunalSaleRows([
      {
        ...ROW,
        address: "1 rue Privée",
        latitude: 48.9,
        longitude: 2.4,
        source_keys: ["a".repeat(64)],
        source_url: "https://example.test/annonce/1",
      } as typeof ROW,
    ]);
    expect(Object.keys(sale).sort()).toEqual([
      "city",
      "id",
      "postponedNewDate",
      "propertyType",
      "saleDate",
      "startingPriceEur",
      "status",
      "surfaceM2",
      "venueType",
    ]);
  });
});

describe("mapTribunalSaleRows : doublons", () => {
  const A = {
    ...ROW,
    id: "245b5afe-0000-4000-8000-000000000001",
    source_group: "245b5afe-0000-4000-8000-000000000001",
  };
  const B = {
    ...ROW,
    id: "003d1fe7-0000-4000-8000-000000000002",
    source_group: "003d1fe7-0000-4000-8000-000000000002",
  };

  it("réunit deux lignes qui partagent une clé d'adresse source, et garde la première", () => {
    // La base normalise et condense les adresses : une même annonce a la même clé.
    const sales = mapTribunalSaleRows([
      { ...A, source_group: B.id },
      { ...B, source_group: B.id },
    ]);
    // Même date : la plus petite identité est gardée.
    expect(sales.map((sale) => sale.id)).toEqual([B.id]);
  });

  it("réunit aussi deux lignes de même identifiant", () => {
    expect(mapTribunalSaleRows([A, A]).map((sale) => sale.id)).toEqual([A.id]);
  });

  it("ne réunit jamais sur la commune, le type, la surface, la date et le prix seuls", () => {
    // Deux lots distincts peuvent partir au même prix le même jour : mieux vaut deux lignes qu'une.
    const sales = mapTribunalSaleRows([
      { ...A, source_group: A.id },
      { ...B, source_group: B.id },
    ]);
    expect(sales).toHaveLength(2);
  });

  it("suit un groupe de trois : la base rend la fermeture transitive (A et B, puis B et C)", () => {
    const C = { ...ROW, id: "ffffffff-0000-4000-8000-000000000003" };
    const sales = mapTribunalSaleRows([
      { ...A, source_group: B.id },
      { ...B, source_group: B.id },
      { ...C, source_group: B.id },
    ]);
    expect(sales).toHaveLength(1);
  });

  it("garde l'ordre reçu, les ventes sans date et celles à la date illisible", () => {
    const sales = mapTribunalSaleRows([
      { ...A, sale_date: "2026-12-01T10:00:00Z" },
      { ...B, sale_date: null },
      { ...ROW, id: "aaaaaaaa-0000-4000-8000-000000000004", sale_date: "pas une date" },
    ]);
    expect(sales.map((sale) => sale.id)).toEqual([
      A.id,
      B.id,
      "aaaaaaaa-0000-4000-8000-000000000004",
    ]);
  });

  it("deux ventes chacune seule dans son groupe d'adresses sources : aucune fusion", () => {
    expect(mapTribunalSaleRows([A, B])).toHaveLength(2);
  });
});

describe("tryLoadTribunalSales", () => {
  beforeEach(() => {
    mocks.rpc.mockReset();
    mocks.client.mockReset();
    mocks.client.mockReturnValue({ rpc: mocks.rpc });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lit les ventes du tribunal par son code, avec la limite de la page", async () => {
    mocks.rpc.mockResolvedValue({ data: [ROW], error: null });

    const result = await tryLoadTribunalSales("justice_tj_1_113");

    expect(mocks.rpc).toHaveBeenCalledWith("get_public_tribunal_sales", {
      p_tribunal_code: "justice_tj_1_113",
      p_limit: TRIBUNAL_PAGE_LISTED_SALES,
    });
    expect(result.status).toBe("ok");
    expect(result.status === "ok" ? result.sales : []).toHaveLength(1);
  });

  it("demande la nouvelle date des seules ventes reportées", async () => {
    const postponed = { ...ROW, id: "00000000-0000-4000-8000-000000000002", status: "postponed" };
    mocks.rpc.mockResolvedValue({
      data: [ROW, { ...postponed, source_group: postponed.id }],
      error: null,
    });
    mocks.newDates.mockResolvedValueOnce(new Map([[postponed.id, "2027-03-12T08:30:00Z"]]));
    const result = await tryLoadTribunalSales("justice_tj_1_93");
    expect(mocks.newDates).toHaveBeenCalledWith([postponed.id]);
    expect(result.status === "ok" && result.sales.map((sale) => sale.postponedNewDate)).toEqual([
      undefined,
      "2027-03-12T08:30:00Z",
    ]);
  });

  it("rend le nombre de lignes reçues, avant dédoublonnage", async () => {
    const duplicate = { ...ROW, id: "00000000-0000-4000-8000-000000000009" };
    mocks.rpc.mockResolvedValue({
      data: [
        { ...ROW, source_group: ROW.id },
        { ...duplicate, source_group: ROW.id },
      ],
      error: null,
    });
    const result = await tryLoadTribunalSales("justice_tj_1_93");
    expect(result.status === "ok" ? [result.received, result.sales.length] : []).toEqual([2, 1]);
  });

  it("distingue un tribunal sans vente d'une lecture en échec", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    expect(await tryLoadTribunalSales("vide")).toEqual({ status: "ok", sales: [], received: 0 });

    mocks.rpc.mockResolvedValue({ data: null, error: new Error("function does not exist") });
    expect(await tryLoadTribunalSales("vide")).toEqual({ status: "error" });
  });

  it("ne lève pas quand Supabase n'est pas configuré", async () => {
    mocks.client.mockReturnValue(null);
    expect(await tryLoadTribunalSales("x")).toEqual({ status: "error" });
  });

  it("se rafraîchit toutes les heures, comme l'activité des tribunaux", async () => {
    const { PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS } =
      await import("./public-tribunal-activity.server");
    expect(TRIBUNAL_SALES_REVALIDATE_SECONDS).toBe(3_600);
    expect(TRIBUNAL_SALES_REVALIDATE_SECONDS).toBe(PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS);
  });
});
