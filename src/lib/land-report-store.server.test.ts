import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ from: vi.fn() }));
const readParcels = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/property-report/repository", () => ({ readCadastralParcels: readParcels }));
import {
  LandReportStoreError,
  readAwaitedSaleIds,
  readLandReportContext,
} from "./land-report-store.server";

const SALE = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2027-01-10T12:00:00.000Z");
const row = {
  id: SALE,
  title: "Maison",
  source_url: "https://annonce.example/1",
  source_name: "licitor",
  tribunal: "Tribunal Judiciaire de Laon",
  address: "1 place de la Mairie",
  city: "Laon",
  postal_code: "02000",
  property_type: "house",
  status: "upcoming",
  sale_date: "2027-02-10",
  risks: [{ risk_type: "flood" }, { risk_type: "asbestos" }, { risk_type: "flood" }],
};

function saleRow(data: unknown, error: unknown = null) {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data, error }),
  };
  db.from.mockReturnValue(query);
}
const parcel = (section: string, parcelNumber: string) => ({
  codeInsee: "02408",
  section,
  parcelNumber,
  parcelId: null,
  matchKind: "reference",
});
const read = async (overrides = {}) => {
  saleRow({ ...row, ...overrides });
  return (await readLandReportContext(SALE, NOW))!;
};

beforeEach(() => {
  vi.resetAllMocks();
  readParcels.mockResolvedValue([]);
});

describe("contexte du dossier du terrain", () => {
  it("décrit la vente avec les règles existantes", async () => {
    const { summary } = await read();
    expect(summary).toMatchObject({
      propertyFamily: "house",
      venue: "court",
      knownRiskTypes: ["asbestos", "flood"],
      closed: false,
    });
  });

  it("une vente passée ou annulée est close", async () => {
    expect((await read({ sale_date: "2026-12-10" })).summary.closed).toBe(true);
    expect((await read({ status: "cancelled" })).summary.closed).toBe(true);
  });

  it("même entrée, même empreinte, quel que soit l'ordre des parcelles enregistrées", async () => {
    readParcels.mockResolvedValue([parcel("AB", "12"), parcel("AC", "7")]);
    const first = await read();
    readParcels.mockResolvedValue([parcel("AC", "7"), parcel("AB", "12")]);
    expect((await read()).inputKey).toBe(first.inputKey);
    expect(first.inputKey).toMatch(/^[0-9a-f]{32}$/);
    readParcels.mockResolvedValue([parcel("AC", "7")]);
    expect((await read()).inputKey).not.toBe(first.inputKey);
  });

  it("le type de bien change le résumé, pas le dossier", async () => {
    const house = await read();
    const flat = await read({ property_type: "apartment" });
    expect(flat.inputKey).toBe(house.inputKey);
    expect(flat.summaryKey).not.toBe(house.summaryKey);
  });

  it("une vente absente n'est pas une panne ; une parcelle illisible en est une", async () => {
    saleRow(null);
    expect(await readLandReportContext(SALE, NOW)).toBeNull();
    readParcels.mockRejectedValue({ code: "57014", message: "secret" });
    await expect(read()).rejects.toThrow(LandReportStoreError);
  });

  it("ne garde de l'erreur de la base que son code", async () => {
    saleRow(null, { code: "42P01", message: "1 place de la Mairie" });
    const failure = await readLandReportContext(SALE, NOW).catch((error: Error) => error);
    expect((failure as Error).message).toBe("Land report sale read refused (code 42P01)");
  });
});

it("lit toutes les pages des ventes attendues, sans demander aucun compte", async () => {
  const selected: string[] = [];
  const pages: Record<string, { sale_id: string }[][]> = {
    user_sale_unlocks: [[{ sale_id: "1" }]],
    user_favorites: [[{ sale_id: "1" }, { sale_id: "2" }], [{ sale_id: "3" }]],
  };
  db.from.mockImplementation((table: string) => {
    const query = {
      select: (columns: string) => {
        selected.push(columns);
        return query;
      },
      not: () => query,
      order: () => query,
      range: async () => ({ data: pages[table].shift() ?? [], error: null }),
    };
    return query;
  });
  expect(await readAwaitedSaleIds()).toEqual(new Set(["1", "2", "3"]));
  expect(new Set(selected)).toEqual(new Set(["sale_id"]));
});
