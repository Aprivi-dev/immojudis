import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  rpc: {} as Record<string, unknown>,
  updates: [] as Row[],
  /** Les fonctions de la base appelées. */
  calls: [] as string[],
  selects: [] as Array<{ table: string; columns: string }>,
  /** La lecture des refus pour droit partiel : ses filtres dans l'ordre, et son échec éventuel. */
  refusalSteps: [] as string[],
  refusalError: null as Row | null,
  /** Ce que la règle des pépites a reçu. */
  pepite: null as Row | null,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => fakeQuery(table),
    rpc: (name: string) => {
      db.calls.push(name);
      return fakeResult(db.rpc[name] ?? []);
    },
  },
}));
vi.mock("@/lib/fee-regime.server", () => ({ openFeeRegimesFromEnv: () => ["tribunal"] }));
vi.mock("@/lib/auction-scenarios.server", () => ({ getAuctionScenarios: async () => null }));
vi.mock("@/lib/pepite-input", () => ({
  evaluateSaleForPepite: (source: Row) => {
    db.pepite = source;
    throw new Error("arrêt du test après la lecture");
  },
}));
vi.mock("@/lib/market-server/radius-analysis", () => ({
  analyzeAtRadius: () => {
    throw new Error("la recherche de ventes comparables ne doit pas partir");
  },
}));

import { estimateMarketDiscountPct } from "@/lib/alert-matches";
import {
  buildSaleValuationInput,
  estimateSaleValueWithEnteredSurface,
  getStoredSaleMarketContext,
  refreshSaleValuationOnDemand,
  runSaleValuationPrecomputeBatch,
  saleValuationFingerprint,
} from "@/lib/sale-market-estimates";
import { runSalePepitesBatch } from "@/lib/sale-pepites-batch";
import { getTribunalListingStatistics } from "@/lib/tribunal-listing-statistics-repository";
import type { AuctionSale } from "@/lib/types";

const SALE_ID = "00000000-0000-4000-8000-000000000955";
const QUOTE = "Nue-propriété d'un appartement, EXTRAIT-A-NE-PAS-SORTIR";

/**
 * L'entrée d'une vente sans droit partiel telle qu'elle est stockée depuis avant la règle, et son
 * empreinte : relevées sur l'ancien code. Si ce test casse, toutes les estimations sont à recalculer.
 */
const STORED_INPUT =
  '{"saleId":"00000000-0000-4000-8000-000000000955","lat":48.8566,"lng":2.3522,"address":"1 rue de Rivoli","city":"Paris","postalCode":"75001","propertyType":"apartment","surfaceKind":"habitable","surfaceScope":"whole_property","surfaceM2":50,"landSurfaceM2":null,"roomsCount":2,"surfaceEstimated":false,"surfaceAssumption":null,"surfaceUncertaintyPct":null}';
const STORED_FINGERPRINT = "57f3ab63426fd77c142b57a7d275a0455a38fee5ec839120822182e6144d810a";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const PARTIAL_FINGERPRINT = sha256(
  STORED_INPUT.replace(/\}$/, ',"partialRights":["bare_ownership","usufruct"]}'),
);

const PARTIAL_PAYLOAD = {
  property_rights: {
    kinds: ["bare_ownership", "usufruct"],
    evidence: [{ kind: "bare_ownership", field: "title", quote: QUOTE }],
  },
};

/** La ligne complète de la vente : le client factice n'en rend que les colonnes demandées. */
function saleRow(rawPayload: Row, overrides: Row = {}): Row {
  return {
    id: SALE_ID,
    title: "Appartement 50 m²",
    address: "1 rue de Rivoli",
    city: "Paris",
    postal_code: "75001",
    property_type: "apartment",
    latitude: 48.8566,
    longitude: 2.3522,
    app_surface_m2: 50,
    habitable_surface_m2: 50,
    carrez_surface_m2: null,
    land_surface_m2: null,
    app_surface_kind: "habitable",
    surface_scope: "whole_property",
    rooms_count: 2,
    bedrooms_count: 1,
    updated_at: "2026-12-01T00:00:00Z",
    status: "upcoming",
    sale_date: "2030-01-10T09:00:00Z",
    first_seen_at: "2026-11-20T09:00:00Z",
    starting_price_eur: 60_000,
    occupancy_status: "vacant",
    source_name: "licitor",
    source_url: "https://example.test/annonce",
    source_urls: [],
    external_id: "955",
    tribunal: "TJ Paris",
    tribunal_code: "justice_tj_paris",
    sale_venue_type: "tribunal",
    sale_verification_status: "verified",
    visit_dates: [],
    raw_payload: rawPayload,
    ...overrides,
  };
}

function estimateRow(fingerprint: string, overrides: Row = {}): Row {
  return {
    auction_sale_id: SALE_ID,
    status: "ready",
    actionable: true,
    input_fingerprint: fingerprint,
    attempt_count: 1,
    last_started_at: "2026-12-10T08:00:00Z",
    refresh_reason: "scheduled_refresh",
    source_updated_at: "2026-12-01T00:00:00Z",
    computed_at: "2026-12-10T08:00:00Z",
    next_refresh_at: "2026-12-17T08:00:00Z",
    last_error_code: null,
    error_message: null,
    estimate: {
      source: "DVF Cerema",
      sampleSize: 12,
      qualityScore: 80,
      estimatedValueEur: 100_000,
      medianPricePerM2: 2_000,
      p10PricePerM2: 1_800,
      p90PricePerM2: 2_200,
      effectiveSampleSize: 10,
      radiusM: 300,
      segment: "apartment",
      areaKind: "urban",
      predictionInterval: { method: "local_jackknife" },
      actionable: true,
    },
    ...overrides,
  };
}

/** Les colonnes demandées, comme PostgREST : « alias:colonne->clé->>clé ». */
function project(row: Row, columns: string): Row {
  if (/[*(]/.test(columns)) return row;
  return Object.fromEntries(
    columns.split(/,\s*/).map((column) => {
      const [alias, path] = column.includes(":") ? column.split(":") : [column, column];
      const value = path!
        .split(/->>?/)
        .reduce<unknown>((current, key) => (current as Row | null)?.[key] ?? null, row);
      return [alias, value];
    }),
  );
}

function fakeResult(data: unknown) {
  const query: Record<string, unknown> = {};
  const chain = () => query;
  for (const method of "eq in is or gt gte lt lte not order limit range".split(" ")) {
    query[method] = chain;
  }
  query.maybeSingle = async () => ({
    data: Array.isArray(data) ? (data[0] ?? null) : data,
    error: null,
  });
  query.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data, error: null }).then(resolve);
  return query;
}

function refusalQuery(table: string) {
  const query: Record<string, unknown> = {
    then: (resolve: (value: unknown) => unknown) =>
      Promise.resolve(
        db.refusalError
          ? { data: null, error: db.refusalError }
          : {
              data: (db.tables[table] ?? []).filter(
                (row) => row.last_error_code === "PARTIAL_RIGHTS",
              ),
              error: null,
            },
      ).then(resolve),
  };
  for (const method of ["eq", "gt", "order", "limit"]) {
    query[method] = (value: unknown) => {
      db.refusalSteps.push(["order", "limit"].includes(method) ? `${method}:${value}` : method);
      return query;
    };
  }
  return query;
}

function fakeQuery(table: string) {
  return {
    select: (columns: string) => {
      db.selects.push({ table, columns });
      // La seule lecture filtrée qui compte ici : les refus pour droit partiel, avec leur vente.
      if (columns.includes("!inner")) return refusalQuery(table);
      const rows = db.tables[table] ?? [];
      return fakeResult(rows.map((row) => project(row, columns)));
    },
    insert: (row: Row) => {
      db.updates.push(row);
      return fakeResult(null);
    },
    upsert: () => fakeResult(null),
    update: (row: Row) => {
      db.updates.push(row);
      return { ...fakeResult([]), eq: chainUpdate, in: chainUpdate, select: chainUpdate };
    },
  };
}
function chainUpdate(): Record<string, unknown> {
  return {
    eq: chainUpdate,
    select: chainUpdate,
    maybeSingle: async () => ({ data: { auction_sale_id: SALE_ID }, error: null }),
  };
}

function givenSale(rawPayload: Row, fingerprint: string, overrides: Row = {}) {
  const sale = saleRow(rawPayload, overrides);
  db.tables = {
    auction_sales: [sale],
    v_auction_sales_app: [sale],
    auction_sale_market_estimates: [estimateRow(fingerprint)],
    outcome_courts: [{ code: "justice_tj_paris", name: "TJ Paris", judicial_region: "Paris" }],
    tribunals: [{ code: "justice_tj_paris", canonical_name: "TJ Paris", aliases: ["TJ Paris"] }],
  };
}

/** L'empreinte que le calcul par lot écrit pour la vente. */
async function batchFingerprint(): Promise<unknown> {
  db.rpc.claim_auction_sale_market_estimates = [
    estimateRow("old", { status: "processing", estimate: null }),
  ];
  await runSaleValuationPrecomputeBatch();
  return db.updates[0]?.input_fingerprint;
}

/** L'estimation que la règle des pépites reçoit pour la vente. */
async function pepiteSource(): Promise<{ partialRights: unknown; estimate: unknown }> {
  await expect(runSalePepitesBatch({ now: new Date("2026-12-20T08:00:00Z") })).rejects.toThrow(
    "arrêt du test après la lecture",
  );
  const estimate = db.pepite?.estimate as { context: { estimate: unknown } } | null;
  return {
    partialRights: db.pepite?.partialRights,
    estimate: estimate?.context.estimate ?? null,
  };
}

/** Nombre de ventes du tribunal comptées avec leur valeur estimée. */
async function tribunalEstimates(): Promise<number> {
  const statistics = await getTribunalListingStatistics(
    { courtCode: "justice_tj_paris", historyMonths: 3 },
    { asOf: new Date("2026-12-20T08:00:00Z") },
  );
  return statistics.activity.startingPriceToDvfRatio.sampleSize;
}

beforeEach(() => {
  db.tables = {};
  db.rpc = {
    claim_cron_lease: "lease",
    release_cron_lease: true,
    get_sale_pepite_mode: "shadow",
  };
  db.updates = [];
  db.calls = [];
  db.selects = [];
  db.refusalSteps = [];
  db.refusalError = null;
  db.pepite = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("aucun appel réseau attendu");
    }),
  );
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("sans droit partiel : l'empreinte stockée reste valable", () => {
  it.each([
    ["aucune clé", {}],
    ["liste vide", { property_rights: { kinds: [] } }],
    ["code inconnu", { property_rights: { kinds: ["full_ownership"] } }],
  ])("à l'octet près, sur les quatre chemins (%s)", async (_label, payload) => {
    const source = project(saleRow(payload), "*") as never;
    const kinds = (payload as { property_rights?: { kinds: unknown } }).property_rights?.kinds;
    const input = buildSaleValuationInput({
      ...(source as object),
      property_rights_kinds: kinds ?? null,
    } as never);
    expect(JSON.stringify(input)).toBe(STORED_INPUT);
    expect(saleValuationFingerprint(input)).toBe(STORED_FINGERPRINT);

    givenSale(payload, STORED_FINGERPRINT);
    // 1. La fiche.
    expect((await getStoredSaleMarketContext(SALE_ID)).estimate).toMatchObject({
      estimatedValueEur: 100_000,
    });
    // 2. Les pépites.
    expect(await pepiteSource()).toMatchObject({
      partialRights: false,
      estimate: { estimatedValueEur: 100_000 },
    });
    // 3. Les statistiques du tribunal.
    expect(await tribunalEstimates()).toBe(1);
    // 4. Le calcul par lot.
    db.updates = [];
    expect(await batchFingerprint()).toBe(STORED_FINGERPRINT);
  });
});

describe("droit partiel mentionné : la même empreinte nouvelle, sur les quatre chemins", () => {
  it("l'ancienne estimation n'est plus servie nulle part, et la fiche dit pourquoi", async () => {
    givenSale(PARTIAL_PAYLOAD, STORED_FINGERPRINT);

    expect(await getStoredSaleMarketContext(SALE_ID)).toEqual({
      ok: false,
      error:
        "Estimation automatique indisponible : l’annonce mentionne une nue-propriété et un usufruit, et l’estimation est calculée pour une pleine propriété.",
      estimate: null,
      status: "insufficient_data",
      code: "PARTIAL_RIGHTS",
      retryAfterSeconds: null,
      computedAt: null,
    });
    expect(await pepiteSource()).toEqual({ partialRights: true, estimate: null });
    expect(await tribunalEstimates()).toBe(0);
    db.updates = [];
    expect(await batchFingerprint()).toBe(PARTIAL_FINGERPRINT);
    expect(PARTIAL_FINGERPRINT).not.toBe(STORED_FINGERPRINT);
  });

  it("les chemins calculent la même empreinte : une estimation qui la porterait serait lue par tous", async () => {
    givenSale(PARTIAL_PAYLOAD, PARTIAL_FINGERPRINT);
    expect(await pepiteSource()).toMatchObject({ estimate: { estimatedValueEur: 100_000 } });
    expect(await tribunalEstimates()).toBe(1);
  });

  it("le calcul par lot enregistre la raison, sans appel réseau ni valeur", async () => {
    givenSale(PARTIAL_PAYLOAD, "old");
    await batchFingerprint();
    expect(db.updates).toContainEqual(
      expect.objectContaining({
        status: "insufficient_data",
        last_error_code: "PARTIAL_RIGHTS",
        estimate: null,
        value_p50_eur: null,
        actionable: false,
      }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("la surface saisie par le compte ne rouvre pas l'estimation", async () => {
    givenSale(PARTIAL_PAYLOAD, "old", { app_surface_m2: null, habitable_surface_m2: null });
    expect(await estimateSaleValueWithEnteredSurface(SALE_ID, 48)).toMatchObject({
      estimate: null,
      status: "insufficient_data",
      code: "PARTIAL_RIGHTS",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("une alerte n'a pas de pourcentage d'écart", async () => {
    const sale = saleRow({}) as unknown as AuctionSale;
    givenSale({}, STORED_FINGERPRINT);
    expect(await estimateMarketDiscountPct(sale)).toBe(40);
    givenSale(PARTIAL_PAYLOAD, STORED_FINGERPRINT);
    expect(await estimateMarketDiscountPct(sale)).toBeNull();
  });

  it("l'extrait de l'annonce ne sort ni des réponses, ni des écritures, ni du journal", async () => {
    givenSale(PARTIAL_PAYLOAD, STORED_FINGERPRINT);
    const context = await getStoredSaleMarketContext(SALE_ID);
    await batchFingerprint();
    const logged = [console.info, console.warn, console.error].flatMap(
      (log) => vi.mocked(log).mock.calls,
    );
    expect(JSON.stringify([context, db.updates, logged])).not.toContain("EXTRAIT");
    for (const { columns } of db.selects) expect(columns).not.toMatch(/evidence|quote/);
  });
});

describe("une vente refusée pour droit partiel dans la file d'estimation", () => {
  const refusedRow = estimateRow("old", {
    status: "insufficient_data",
    estimate: null,
    last_error_code: "PARTIAL_RIGHTS",
    error_message: "ancien motif",
  });

  it("la mention disparue, la fiche ne sert plus l'ancien motif et remet la vente en calcul", async () => {
    givenSale({}, "old");
    db.tables.auction_sale_market_estimates = [refusedRow];
    expect(await getStoredSaleMarketContext(SALE_ID)).toMatchObject({
      status: "queued",
      code: null,
    });
    await refreshSaleValuationOnDemand(SALE_ID);
    expect(db.calls).toContain("enqueue_auction_sale_market_estimate");
  });

  it("la mention disparue, le calcul par lot la reprend au passage suivant, avant de réserver", async () => {
    givenSale({}, "old");
    db.tables.auction_sale_market_estimates = [
      { ...refusedRow, sale: { status: "upcoming", property_rights_kinds: null } },
    ];
    const now = new Date("2026-12-20T08:00:00Z");
    await runSaleValuationPrecomputeBatch({ now });
    expect(db.updates[0]).toEqual({ next_refresh_at: now.toISOString() });
  });

  it("lit les refus dans un ordre stable, avant de limiter leur nombre", async () => {
    givenSale({}, "old");
    db.tables.auction_sale_market_estimates = [];
    await runSaleValuationPrecomputeBatch();
    expect(db.refusalSteps).toEqual(["eq", "gt", "order:auction_sale_id", "limit:1000"]);
  });

  it("la lecture des refus en échec ne bloque pas le calcul par lot, et se dit sans donnée de la vente", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    givenSale({}, "old");
    db.tables.auction_sale_market_estimates = [refusedRow];
    db.refusalError = { code: "57014", message: `délai dépassé pour ${SALE_ID}` };
    await runSaleValuationPrecomputeBatch();
    expect(db.calls).toContain("claim_auction_sale_market_estimates");
    expect(warn.mock.calls).toEqual([["[valuation] refus pour droit partiel non relus (57014)"]]);
    warn.mockRestore();
  });

  it("la mention toujours là, rien n'est remis en file : ni par lot, ni par la fiche", async () => {
    givenSale(PARTIAL_PAYLOAD, "old");
    db.tables.auction_sale_market_estimates = [
      { ...refusedRow, sale: { status: "upcoming", property_rights_kinds: ["usufruct"] } },
    ];
    await runSaleValuationPrecomputeBatch();
    expect(db.updates).toEqual([]);
    db.calls = [];
    expect(await refreshSaleValuationOnDemand(SALE_ID)).toMatchObject({ code: "PARTIAL_RIGHTS" });
    expect(db.calls).toEqual([]);
  });

  it.each([
    ["date passée", { sale_date: "2020-01-10T09:00:00Z" }],
    ["sortie des ventes à venir", { status: "past" }],
  ])("une vente passée n'est pas remise en file (%s)", async (_label, overrides) => {
    givenSale({}, "old", overrides);
    db.tables.auction_sale_market_estimates = [];
    expect(await refreshSaleValuationOnDemand(SALE_ID)).toMatchObject({
      estimate: null,
      status: "failed",
      salePast: true,
      retryAfterSeconds: null,
    });
    expect(db.calls).toEqual([]);
  });
});
