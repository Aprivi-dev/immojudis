import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ from: vi.fn() }));
const readParcels = vi.hoisted(() => vi.fn());
const excluded = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/document-reading-exclusions.server", () => ({ excludedSaleIds: excluded }));
vi.mock("@/lib/property-report/repository", () => ({ readCadastralParcels: readParcels }));
import { LAND_BUILDINGS_VERSION } from "./land-planning/buildings";
import type { LandReportContext } from "./land-report-store.server";
import {
  emptyLandReport,
  LandReportStoreError,
  markLandSaleRead,
  postponeLandReport,
  readAwaitedSaleIds,
  readLandReportContext,
  readSaleIdsWithoutBuildings,
  readUpcomingLandSales,
  readWithheldSaleIds,
  updateLandSummary,
  upsertLandReport,
} from "./land-report-store.server";

const SALE = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2027-01-10T12:00:00.000Z");
const row = {
  id: SALE,
  title: "Maison",
  updated_at: "2027-01-09T08:00:00Z",
  source_url: "https://annonce.example/1",
  source_urls: ["https://doublon.example/1"],
  source_name: "licitor",
  tribunal: "Tribunal Judiciaire de Laon",
  address: "1 place de la Mairie",
  city: "Laon",
  postal_code: "02000",
  property_type: "house",
  status: "upcoming",
  sale_date: "2027-02-10",
  risks: [
    { risk_type: "physical", risk_label: "plomb" },
    { risk_type: "physical", risk_label: "amiante" },
  ],
};

/** Ne rend que les colonnes demandées, comme la base. */
function saleRow(data: Record<string, unknown> | null, error: unknown = null) {
  let columns: string[] = [];
  const query = {
    select: (names: string) => {
      columns = names.split(",").map((name) => name.trim());
      return query;
    },
    eq: () => query,
    maybeSingle: async () => ({
      data:
        data && Object.fromEntries(Object.entries(data).filter(([key]) => columns.includes(key))),
      error,
    }),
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
  excluded.mockResolvedValue(new Set());
});

describe("contexte du dossier du terrain", () => {
  it("décrit la vente avec les règles existantes", async () => {
    const { summary } = await read();
    expect(summary).toMatchObject({
      propertyFamily: "house",
      venue: "court",
      asbestosRaised: true,
      closed: false,
    });
  });

  it("ne retient l'amiante que sous son libellé", async () => {
    const risks = [{ risk_type: "physical", risk_label: "plomb" }];
    expect((await read({ risks })).summary.asbestosRaised).toBe(false);
  });

  it("porte la date de la vente lue, et ne demande ni photo ni avocat", async () => {
    saleRow(row);
    const select = vi.spyOn(db.from(""), "select");
    expect((await readLandReportContext(SALE, NOW))!.saleUpdatedAt).toBe(row.updated_at);
    expect(select.mock.calls[0][0]).not.toMatch(/\*|media|lawyer|documents/);
  });

  it("dit la vente exclue par une de ses URL", async () => {
    excluded.mockResolvedValue(new Set([SALE]));
    expect((await read()).withheld).toBe(true);
    expect(excluded.mock.calls[0][0][0]).toMatchObject({
      source_url: row.source_url,
      source_urls: row.source_urls,
    });
  });

  it("exclusions illisibles : aucune vente, et seulement le code de l'erreur", async () => {
    excluded.mockRejectedValue({ code: "57014", message: "https://annonce.example/1" });
    const failure = await read().catch((error: Error) => error);
    expect(failure).toBeInstanceOf(LandReportStoreError);
    expect((failure as Error).message).toBe("Land report exclusions read refused (code 57014)");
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

  describe("parcelles lues dans une pièce", () => {
    const piece = {
      parcel_refs: [{ prefix: "000", section: "AB", number: "12" }],
      total_area_m2: 640,
      document_type: "pv_huissier",
      document_url: "https://piece.example/pv.pdf",
      page_number: 4,
      checked_at: "2027-01-10T08:00:00+00:00",
    };

    it("changent l'empreinte de leur vente, citent la pièce, et datent la lecture", async () => {
      const without = await read();
      const { input, inputKey, summary, document, saleUpdatedAt } = await read(piece);
      expect(input).toMatchObject({
        references: [{ section: "AB", number: "12", prefix: null, source: "document" }],
        documentAreaM2: 640,
      });
      expect(inputKey).not.toBe(without.inputKey);
      expect(summary.citingDocument).toEqual({
        label: "le procès-verbal du commissaire de justice",
        page: 4,
        url: piece.document_url,
      });
      expect(document).toMatchObject({ areaM2: 640 });
      expect(saleUpdatedAt).toBe(piece.checked_at);
    });

    it("déjà connues de la vente : même empreinte, aucune pièce citée, mais comptées", async () => {
      readParcels.mockResolvedValue([parcel("AB", "12")]);
      const without = await read();
      const known = await read(piece);
      expect(known.inputKey).toBe(without.inputKey);
      expect(known.summaryKey).toBe(without.summaryKey);
      expect(known.document).not.toBeNull();
    });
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

describe("ventes à relire", () => {
  /** Une seule page par table, puis rien. */
  const tables = (rows: Record<string, unknown[]>) => {
    db.from.mockImplementation((table: string) => {
      const query = new Proxy(
        {},
        {
          get: (_target, name) =>
            name === "then"
              ? (done: (value: unknown) => void) =>
                  done({ data: rows[table]?.splice(0) ?? [], error: null })
              : () => query,
        },
      );
      return query;
    });
  };

  it("une pièce lue après la dernière modification compte comme une modification", async () => {
    const upcoming = (id: string) => ({ id, updated_at: "2027-01-05T00:00:00Z", sale_date: "x" });
    tables({
      v_auction_sales_app: [upcoming("1"), upcoming("2"), upcoming("3")],
      auction_sale_document_parcel_refs: [
        { sale_id: "1", checked_at: "2027-01-09T00:00:00Z" },
        { sale_id: "2", checked_at: "2027-01-01T00:00:00Z" },
      ],
    });
    expect((await readUpcomingLandSales(NOW)).map(({ updatedAt }) => updatedAt)).toEqual([
      "2027-01-09T00:00:00Z",
      "2027-01-05T00:00:00Z",
      "2027-01-05T00:00:00Z",
    ]);
  });

  it("bâtiments à lire : parcelle retenue, jamais lus ou lus par une autre version", async () => {
    const line = (sale_id: string, level: string | null, buildings_version: string | null) => ({
      sale_id,
      level,
      buildings_version,
    });
    tables({
      auction_sale_land_reports: [
        line("1", "confirmed", null),
        line("2", "probable", "ancienne"),
        line("3", "confirmed", LAND_BUILDINGS_VERSION),
        line("4", "doubtful", null),
        line("5", null, null),
      ],
    });
    expect(await readSaleIdsWithoutBuildings(["1", "2", "3", "4", "5"])).toEqual(
      new Set(["1", "2"]),
    );
  });
});

describe("écritures", () => {
  /** Chaque appel de la requête, dans l'ordre. */
  function recorder() {
    const calls: [string, ...unknown[]][] = [];
    const query = new Proxy(
      {},
      {
        get: (_target, name: string) =>
          name === "then"
            ? (done: (value: unknown) => void) => done({ data: [], error: null })
            : (...args: unknown[]) => {
                calls.push([name, ...args]);
                return query;
              },
      },
    );
    db.from.mockReturnValue(query);
    return calls;
  }
  const argument = (calls: [string, ...unknown[]][], name: string) =>
    calls.find(([called]) => called === name)?.[1];

  it("retire ce qu'un `jsonb` refuse, dans le dossier comme dans le résumé", async () => {
    const calls = recorder();
    const text = "R\u0000èg\ud800le 😀";
    await upsertLandReport({ sale_id: SALE, report: { rules: [{ text }] } } as never);
    expect(argument(calls, "upsert")).toMatchObject({ report: { rules: [{ text: "Règle 😀" }] } });
    await updateLandSummary(SALE, {} as LandReportContext, { points: [text] } as never, {
      attemptedAt: NOW.toISOString(),
    });
    expect(argument(calls, "update")).toMatchObject({ summary: { points: ["Règle 😀"] } });
  });

  it("n'écrit un résumé que sur la lecture dont il vient : un dossier relu entre-temps garde le sien", async () => {
    const calls = recorder();
    await updateLandSummary(SALE, { inputKey: "a", summaryKey: "b" }, {} as never, {
      attemptedAt: NOW.toISOString(),
    });
    expect(calls).toContainEqual(["eq", "attempted_at", NOW.toISOString()]);
  });

  it("note la date de la vente lue, pas l'heure", async () => {
    const calls = recorder();
    await markLandSaleRead(SALE, { saleUpdatedAt: row.updated_at });
    expect(argument(calls, "update")).toEqual({ sale_read_at: row.updated_at });
  });

  it("vide la ligne d'une vente exclue : ni dossier, ni résumé, ni empreinte, avec son motif", async () => {
    const calls = recorder();
    await emptyLandReport(SALE, NOW);
    expect(argument(calls, "update")).toMatchObject({
      input_key: "0".repeat(32),
      report: null,
      computed_at: null,
      summary: null,
      summary_key: null,
      last_failure: "withheld",
    });
    expect(calls).toContainEqual(["eq", "sale_id", SALE]);
  });

  it("reporte une vente en échec sans toucher au dossier gardé", async () => {
    const calls = recorder();
    await postponeLandReport(SALE, { now: NOW, nextCheckAt: NOW, failureCount: 1 });
    expect(calls[0]).toMatchObject(["upsert", {}, { ignoreDuplicates: true }]);
    expect(Object.keys(argument(calls, "update") as object)).toEqual([
      "attempted_at",
      "next_check_at",
      "failure_count",
      "last_failure",
    ]);
  });

  it("cherche les exclusions par paquets", async () => {
    const calls = recorder();
    excluded.mockResolvedValue(new Set(["7"]));
    const ids = Array.from({ length: 250 }, (_, index) => String(index));
    expect(await readWithheldSaleIds(ids)).toEqual(new Set(["7"]));
    expect(calls.filter(([name]) => name === "in").length).toBeGreaterThan(1);
  });
});
