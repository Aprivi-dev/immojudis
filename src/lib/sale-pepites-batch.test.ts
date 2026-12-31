import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PepiteEvaluation, PepiteInput } from "@/lib/pepite-policy";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
  mode: "shadow" as string | null,
  modeError: null as { code?: string; message: string } | null,
  online: [] as Row[],
  stored: [] as Row[],
  storedError: null as { code?: string; message: string } | null,
  fullRows: new Map<string, Row>(),
  estimates: new Map<string, Row>(),
  upserts: [] as Row[][],
  upsertError: null as { code?: string; message: string } | null,
  readError: null as { message: string } | null,
  touched: [] as string[],
  fullReads: [] as string[][],
  evaluations: new Map<string, unknown>(),
  evaluateError: new Set<string>(),
  scenarioCalls: [] as string[],
  /** Ventes dont la ligne `auction_sales` (empreinte) est introuvable. */
  missingInputs: new Set<string>(),
  /** Ventes dont l'écriture est refusée par la base (contrainte), même seule. */
  upsertRejects: new Set<string>(),
  /** Envois successifs de lignes : `true` = refusé comme bloqué par un verrou de ligne (57014). */
  busyUpserts: [] as boolean[],
  /** Tout envoi est refusé comme bloqué par un verrou de ligne. */
  alwaysBusy: false,
  /** Nombre d'envois tentés (réussis ou non). */
  upsertAttempts: 0,
  /** Bail du traitement : `"held"` = une autre passe le tient ; `"missing"` = fonction absente. */
  lease: "free" as "free" | "held" | "missing",
  /** Appelé après chaque évaluation (tests : faire avancer l'horloge). */
  afterEvaluate: null as (() => void) | null,
  leaseCalls: [] as string[],
  /** Lectures de `v_auction_sales_app` (hors lecture complète) : filtre de statut et curseur. */
  onlineReads: [] as Array<{ status: string | null; notUpcoming: boolean; after: string | null }>,
  /** Ce que le calcul a reçu comme estimation, par vente. */
  estimateArgs: new Map<string, unknown>(),
  /** Règle de la dernière évaluation et verdict d'inondation reçu, par vente. */
  floodArgs: new Map<string, { flood: unknown; ruleVersion: unknown }>(),
  /** La base ne connaît pas encore les colonnes de version de l'estimation (migration 20261108140000). */
  legacyColumns: false,
  /** Détails et motifs stockés des pépites publiées, par vente (lus pendant le gel). */
  /** Ventes dont l'annonce mentionne un droit partiel. */
  partialRights: new Set<string>(),
  nowArgs: new Map<string, Date>(),
  storedDetails: new Map<string, { details: unknown; reason_codes: string[] }>(),
  /** Verdicts d'inondation stockés ; `null` : la table n'existe pas (migration non appliquée). */
  floodRows: [] as Row[] | null,
  /** Codes commune des ventes ; `null` : la table n'existe pas. */
  communeRows: [] as Row[] | null,
  /** Règle v1.2 : diagnostics ADEME, lectures de pièces, classe DPE de l'annonce et agrégats de marché. */
  dpeRows: [] as Row[],
  dpeError: null as unknown,
  readingRows: [] as Row[],
  listingDpe: new Map<string, string>(),
  piecesDpe: new Map<string, string>(),
  marketRows: [] as Row[],
  marketError: null as unknown,
  /** Lectures de la règle v1.2 reçues par le calcul, par vente. */
  v12Args: new Map<string, unknown>(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => new FakeQuery(table),
    rpc: async (name: string) => {
      if (name === "claim_cron_lease") {
        db.leaseCalls.push(name);
        if (db.lease === "missing") {
          return { data: null, error: { code: "PGRST202", message: "absente" } };
        }
        return { data: db.lease === "held" ? null : "lease-token", error: null };
      }
      if (name === "release_cron_lease") {
        db.leaseCalls.push(name);
        return { data: true, error: null };
      }
      if (name === "get_commune_market_trends") {
        db.touched.push(`rpc:${name}`);
        return { data: db.marketError ? null : db.marketRows, error: db.marketError };
      }
      db.touched.push(`rpc:${name}`);
      if (db.modeError) return { data: null, error: db.modeError };
      return { data: db.mode, error: null };
    },
  },
}));
vi.mock("@/lib/fee-regime.server", () => ({
  openFeeRegimesFromEnv: () => ["tribunal", "notary_auction", "notary_online"],
}));
vi.mock("@/lib/auction-scenarios.server", () => ({
  getAuctionScenarios: async (sale: { id: string }) => {
    db.scenarioCalls.push(sale.id);
    return { scenarios: null };
  },
}));
vi.mock("@/lib/sale-market-estimates", () => ({
  SALE_INPUT_SELECT: "id,title",
  buildSaleValuationInput: (row: Row) => ({ saleId: row.id }),
  saleValuationFingerprint: () => "fingerprint",
  marketContextFromStoredRow: (row: Row | null, fingerprint?: string) => ({
    ok: row != null,
    error: null,
    estimate: row ? { fingerprint } : null,
  }),
}));
vi.mock("@/lib/pepite-input", () => ({
  evaluateSaleForPepite: (
    {
      sale,
      estimate,
      flood,
      v12,
      now,
    }: { sale: { id: string }; estimate?: unknown; flood?: unknown; v12?: unknown; now: Date },
    ruleVersion?: unknown,
  ) => {
    db.estimateArgs.set(sale.id, estimate ?? null);
    db.floodArgs.set(sale.id, { flood, ruleVersion });
    db.v12Args.set(sale.id, v12);
    db.nowArgs.set(sale.id, now);
    db.afterEvaluate?.();
    if (db.evaluateError.has(sale.id)) throw new Error(`boom ${sale.id}`);
    const entry = db.evaluations.get(sale.id) as
      | { evaluation: PepiteEvaluation; input?: PepiteInput; facts: Row }
      | undefined;
    if (!entry) throw new Error(`pas d'évaluation prévue pour ${sale.id}`);
    // Comme la vraie fonction : les faits portent le verdict d'inondation sous les règles v2 et v2.1 seulement.
    return {
      ...entry,
      facts: {
        ...entry.facts,
        flood: ruleVersion === "pepite-v2" || ruleVersion === "pepite-v2.2" ? flood : null,
      },
    };
  },
}));

import {
  buildNotApplicableRow,
  buildPepiteRow,
  currentPepiteVersions,
  isObsoleteEvaluation,
  isUpcomingSale,
  keepsLastEvaluation,
  pepiteDetails,
  pickPendingSales,
  runSalePepitesBatch,
  SALE_PEPITES_WRITE_DEADLINE_MS,
  storedStateFor,
  type OnlineSale,
  type StoredEvaluation,
} from "./sale-pepites-batch";
import { CEILING_ENGINE_VERSION } from "./bid-ceiling-engine";
import { FLOOD_DERIVE_VERSION } from "./flood-risk";
import { floodPositionKey } from "./flood-risk-position.server";
import { evaluatePepite } from "./pepite-policy";
import { pepiteCriteriaViews, pepiteDetailView } from "./sale-pepite-view";

class FakeQuery implements PromiseLike<{ data: unknown; error: unknown }> {
  private ids: string[] | null = null;
  private page: [number, number] = [0, 999];
  private upsertRows: Row[] | null = null;
  private columns = "";
  private statusEq: string | null = null;
  private notUpcoming = false;
  private after: string | null = null;
  private max = 1000;

  constructor(private readonly table: string) {}

  select(columns: string) {
    this.columns = columns;
    return this;
  }
  order() {
    return this;
  }
  eq(column: string, value: string) {
    if (column === "status") this.statusEq = value;
    return this;
  }
  or() {
    this.notUpcoming = true;
    return this;
  }
  gt(_column: string, value: string) {
    this.after = value;
    return this;
  }
  limit(count: number) {
    this.max = count;
    return this;
  }
  range(from: number, to: number) {
    this.page = [from, to];
    return this;
  }
  in(_column: string, ids: string[]) {
    this.ids = ids;
    return this;
  }
  upsert(rows: Row[]) {
    this.upsertRows = rows;
    return this;
  }

  then<TResult1 = { data: unknown; error: unknown }, TResult2 = never>(
    onfulfilled?:
      | ((value: { data: unknown; error: unknown }) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.run()).then(onfulfilled, onrejected);
  }

  private run(): { data: unknown; error: unknown } {
    db.touched.push(this.table);
    if (this.upsertRows) {
      if (db.upsertError) return { data: null, error: db.upsertError };
      db.upsertAttempts += 1;
      if (db.alwaysBusy || db.busyUpserts.shift()) {
        return { data: null, error: { code: "57014", message: "statement timeout" } };
      }
      if (db.legacyColumns && this.upsertRows.some((row) => "estimate_model_version" in row)) {
        return { data: null, error: { code: "PGRST204", message: "Could not find the column" } };
      }
      if (this.upsertRows.some((row) => db.upsertRejects.has(row.sale_id as string))) {
        return { data: null, error: { code: "23514", message: "check constraint (80000)" } };
      }
      db.upserts.push(this.upsertRows);
      return { data: null, error: null };
    }
    switch (this.table) {
      case "auction_sale_pepites":
        if (db.storedError) return { data: null, error: db.storedError };
        if (this.ids && this.columns.includes("details")) {
          return {
            data: this.ids.flatMap((id) =>
              db.storedDetails.has(id) ? [{ sale_id: id, ...db.storedDetails.get(id)! }] : [],
            ),
            error: null,
          };
        }
        return { data: db.stored.slice(this.page[0], this.page[1] + 1), error: null };
      case "v_auction_sales_app":
        if (this.columns === "*") {
          if (db.readError) return { data: null, error: db.readError };
          db.fullReads.push(this.ids ?? []);
          return {
            data: (this.ids ?? []).flatMap((id) =>
              db.fullRows.has(id) ? [db.fullRows.get(id)] : [],
            ),
            error: null,
          };
        }
        // Lecture par curseur sur `id`, filtrée par statut dans la base.
        db.onlineReads.push({
          status: this.statusEq,
          notUpcoming: this.notUpcoming,
          after: this.after,
        });
        return {
          data: db.online
            .filter((row) =>
              this.notUpcoming
                ? row.status !== "upcoming"
                : this.statusEq == null || row.status === this.statusEq,
            )
            .filter((row) => this.after == null || String(row.id) > this.after)
            .sort((left, right) => String(left.id).localeCompare(String(right.id)))
            .slice(0, this.max),
          error: null,
        };
      case "auction_sale_flood_risk":
        if (db.floodRows == null) {
          return { data: null, error: { code: "PGRST205", message: "Could not find the table" } };
        }
        return { data: db.floodRows.slice(this.page[0], this.page[1] + 1), error: null };
      case "auction_sale_communes":
        if (db.communeRows == null) {
          return { data: null, error: { code: "PGRST205", message: "Could not find the table" } };
        }
        return { data: db.communeRows.slice(this.page[0], this.page[1] + 1), error: null };
      case "auction_sales":
        return {
          data: (this.ids ?? [])
            .filter((id) => !db.missingInputs.has(id))
            .map((id) => ({
              id,
              score_status: null,
              property_rights_kinds: db.partialRights.has(id) ? ["undivided_share"] : null,
              dpe_listing_class: db.listingDpe.get(id) ?? null,
              dpe_pieces_class: db.piecesDpe.get(id) ?? null,
            })),
          error: null,
        };
      case "auction_sale_dpe_matches":
        if (db.dpeError) return { data: null, error: db.dpeError };
        return { data: db.dpeRows, error: null };
      case "auction_document_readings":
        return {
          data: db.readingRows.filter((row) => (this.ids ?? []).includes(row.sale_id as string)),
          error: null,
        };
      case "auction_sale_market_estimates":
        if (this.ids) {
          return {
            data: this.ids.flatMap((id) => (db.estimates.has(id) ? [db.estimates.get(id)] : [])),
            error: null,
          };
        }
        return {
          data: [...db.estimates.values()].slice(this.page[0], this.page[1] + 1),
          error: null,
        };
      default:
        return { data: [], error: null };
    }
  }
}

const NOW = new Date("2026-11-01T12:00:00.000Z");
const FUTURE = "2026-12-15T10:00:00.000Z";
const EVALUATED = "2026-11-01T08:00:00.000Z";
const BEFORE = "2026-11-01T07:00:00.000Z";
const AFTER = "2026-11-01T09:00:00.000Z";
const VERSIONS = currentPepiteVersions();

function stored(saleId: string, overrides: Partial<StoredEvaluation> = {}): StoredEvaluation {
  return {
    saleId,
    status: "not_pepite",
    evaluatedAt: EVALUATED,
    ruleVersion: VERSIONS.rule,
    engineVersion: CEILING_ENGINE_VERSION,
    regimeVersion: VERSIONS.regimes[0] ?? null,
    isPepite: false,
    favorableStreak: 0,
    frozenAt: null,
    lastFavorableAt: null,
    dataMissingSince: null,
    inputStartingPriceEur: 80_000,
    firstPepiteAt: null,
    ...overrides,
  };
}

function online(id: string, overrides: Partial<OnlineSale> = {}): OnlineSale {
  return {
    id,
    updatedAt: BEFORE,
    status: "upcoming",
    saleDate: FUTURE,
    venueType: "tribunal",
    startingPriceEur: 80_000,
    ...overrides,
  };
}

function storedRow(saleId: string, overrides: Partial<StoredEvaluation> = {}): Row {
  const row = stored(saleId, overrides);
  return {
    sale_id: row.saleId,
    status: row.status,
    last_favorable_at: row.lastFavorableAt,
    data_missing_since: row.dataMissingSince,
    evaluated_at: row.evaluatedAt,
    rule_version: row.ruleVersion,
    engine_version: row.engineVersion,
    regime_version: row.regimeVersion,
    is_pepite: row.isPepite,
    favorable_streak: row.favorableStreak,
    frozen_at: row.frozenAt,
    input_starting_price_eur: row.inputStartingPriceEur,
    first_pepite_at: row.firstPepiteAt,
  };
}

function favorableEvaluation(): PepiteEvaluation {
  const base = evaluatePepite(
    {
      regime: "notary_online",
      upcoming: true,
      startingPriceEur: 80_000,
      estimate: {
        actionable: true,
        reliability: "forte",
        effectiveSampleSize: 12,
        surfaceEstimated: false,
        publicGatePassed: true,
        centralValueEur: 200_000,
        lowValueEur: 180_000,
      },
      ceiling: { available: true, referenceEur: 120_000, totalCostAt: (price) => price * 1.2 },
      scenarios: null,
      signals: {
        landOrMixed: false,
        occupancy: "libre",
        degradedCondition: false,
        valuationConflict: false,
        aiBlocked: false,
        verificationConflict: false,
        probableDuplicate: false,
        unqualifiedRisks: false,
      },
      flood: { verdict: "none_found", ppriChecked: true },
    },
    "pepite-v2",
  );
  expect(base.status).toBe("pepite");
  return base;
}

function facts(overrides: Row = {}) {
  return {
    regimeKey: "notary_online",
    regimeVersion: VERSIONS.regimes[0] ?? null,
    venueType: "notary",
    startingPriceColumnEur: 80_000,
    estimateComputedAt: "2026-10-30T08:00:00.000Z",
    estimateModelVersion: "model-2026-10",
    estimateEngineKind: "hybrid_lightgbm",
    saleDate: FUTURE,
    occupancy: "libre",
    conditionStatus: "unknown",
    propertyType: "apartment",
    estimateReliability: "forte",
    estimateEffectiveSample: 12,
    gapDiscountPct: 60,
    scenarios: null,
    ...overrides,
  };
}

function setSales(ids: string[], overrides: Partial<OnlineSale> = {}) {
  db.online = ids.map((id) => ({
    id,
    updated_at: BEFORE,
    status: overrides.status ?? "upcoming",
    sale_date: overrides.saleDate === undefined ? FUTURE : overrides.saleDate,
    sale_venue_type: overrides.venueType ?? "notary",
    starting_price_eur: 80_000,
  }));
  db.fullRows = new Map(ids.map((id) => [id, { id, sale_date: FUTURE, tribunal_code: null }]));
  for (const id of ids) {
    db.estimates.set(id, {
      auction_sale_id: id,
      computed_at: "2026-10-30T08:00:00.000Z",
      estimate: { qualityLabel: "forte" },
      model_version_id: null,
      engine_kind: "comparable_ensemble",
    });
    db.evaluations.set(id, { evaluation: favorableEvaluation(), facts: facts() });
  }
}

beforeEach(() => {
  db.mode = "shadow";
  db.modeError = null;
  db.online = [];
  db.stored = [];
  db.storedError = null;
  db.fullRows = new Map();
  db.estimates = new Map();
  db.upserts = [];
  db.upsertError = null;
  db.readError = null;
  db.touched = [];
  db.fullReads = [];
  db.evaluations = new Map();
  db.evaluateError = new Set();
  db.scenarioCalls = [];
  db.missingInputs = new Set();
  db.upsertRejects = new Set();
  db.busyUpserts = [];
  db.alwaysBusy = false;
  db.upsertAttempts = 0;
  db.lease = "free";
  db.afterEvaluate = null;
  db.leaseCalls = [];
  db.onlineReads = [];
  db.estimateArgs = new Map();
  db.floodArgs = new Map();
  db.floodRows = [];
  db.communeRows = [];
  db.partialRights = new Set();
  db.nowArgs = new Map();
  db.storedDetails = new Map();
  db.legacyColumns = false;
  db.dpeRows = [];
  db.dpeError = null;
  db.readingRows = [];
  db.listingDpe = new Map();
  db.piecesDpe = new Map();
  db.marketRows = [];
  db.marketError = null;
  db.v12Args = new Map();
  vi.unstubAllEnvs();
});

describe("pickPendingSales", () => {
  const dates = new Map<string, string | null>();

  it("ne reprend pas une évaluation récente, à jour et à la bonne version", () => {
    expect(pickPendingSales([online("a")], [stored("a")], dates, VERSIONS, NOW)).toEqual([]);
  });

  it("ordonne : jamais évaluées, version obsolète, vente modifiée, évaluations de plus de 24 h", () => {
    const sales = [
      online("aged", { updatedAt: "2026-10-30T00:00:00.000Z" }),
      online("modified", { updatedAt: AFTER }),
      online("obsolete"),
      online("never-old", { updatedAt: "2026-10-20T00:00:00.000Z" }),
      online("never-new", { updatedAt: AFTER }),
    ];
    const evaluations = [
      stored("aged", { evaluatedAt: "2026-10-31T08:00:00.000Z" }),
      stored("modified"),
      stored("obsolete", { ruleVersion: "pepite-v0" }),
    ];

    expect(pickPendingSales(sales, evaluations, dates, VERSIONS, NOW)).toEqual([
      "never-new",
      "never-old",
      "obsolete",
      "modified",
      "aged",
    ]);
  });

  it("reprend une vente dont l'estimation est plus récente que la dernière évaluation", () => {
    const estimates = new Map([["a", AFTER]]);
    expect(pickPendingSales([online("a")], [stored("a")], estimates, VERSIONS, NOW)).toEqual(["a"]);
    const older = new Map([["a", BEFORE]]);
    expect(pickPendingSales([online("a")], [stored("a")], older, VERSIONS, NOW)).toEqual([]);
  });

  it("reprend une évaluation de plus de 24 h, pas de 24 h pile", () => {
    const exactly = new Date(Date.parse(EVALUATED) + 24 * 3_600_000);
    expect(pickPendingSales([online("a")], [stored("a")], dates, VERSIONS, exactly)).toEqual([]);
    const after = new Date(exactly.getTime() + 1);
    expect(pickPendingSales([online("a")], [stored("a")], dates, VERSIONS, after)).toEqual(["a"]);
  });

  it("une autre version du moteur de plafond ou d'un régime rend l'évaluation obsolète", () => {
    for (const change of [{ engineVersion: "2020-01-01.1" }, { regimeVersion: "regime-inconnu" }]) {
      expect(pickPendingSales([online("a")], [stored("a", change)], dates, VERSIONS, NOW)).toEqual([
        "a",
      ]);
    }
    // Pas de régime (vente non applicable) : rien à comparer.
    expect(isObsoleteEvaluation(stored("a", { regimeVersion: null }), VERSIONS)).toBe(false);
  });

  it("une évaluation calculée par le moteur « 2026-10-26.2 » (taxe foncière devinée) est obsolète", () => {
    const old = stored("a", { engineVersion: "2026-10-26.2" });
    expect(VERSIONS.engine).toBe(CEILING_ENGINE_VERSION);
    expect(VERSIONS.engine).not.toBe("2026-10-26.2");
    expect(isObsoleteEvaluation(old, VERSIONS)).toBe(true);
    expect(pickPendingSales([online("a")], [old], dates, VERSIONS, NOW)).toEqual(["a"]);
  });

  it("une évaluation stockée « pepite-v1.3 » (valeur littérale) n'est obsolète que si l'interrupteur v2 est ouvert", () => {
    const evaluation = stored("a", { ruleVersion: "pepite-v1.3" });
    const closed = currentPepiteVersions({});
    const open = currentPepiteVersions({ PEPITE_RULE_V2_ENABLED: "true" });
    expect(closed.rule).toBe("pepite-v1.3");
    expect(open.rule).toBe("pepite-v2.2");
    // Interrupteur absent : la règle v1.3 reste appliquée, rien à refaire.
    expect(isObsoleteEvaluation(evaluation, closed)).toBe(false);
    expect(pickPendingSales([online("a")], [evaluation], dates, closed, NOW)).toEqual([]);
    // Interrupteur ouvert : l'évaluation v1.3 est obsolète et la vente est réévaluée.
    expect(isObsoleteEvaluation(evaluation, open)).toBe(true);
    expect(pickPendingSales([online("a")], [evaluation], dates, open, NOW)).toEqual(["a"]);
    // Et réciproquement : une évaluation « pepite-v2.2 » est obsolète une fois l'interrupteur refermé (retour arrière).
    const v22 = stored("a", { ruleVersion: "pepite-v2.2" });
    expect(isObsoleteEvaluation(v22, closed)).toBe(true);
    expect(isObsoleteEvaluation(v22, open)).toBe(false);
  });

  it("les évaluations des règles antérieures (v1.1, v1.2, v2 et v2.1) sont obsolètes, sous l'un comme sous l'autre interrupteur, et réévaluées pépites publiées d'abord", () => {
    const closed = currentPepiteVersions({});
    const open = currentPepiteVersions({ PEPITE_RULE_V2_ENABLED: "true" });
    for (const ruleVersion of ["pepite-v1.1", "pepite-v1.2", "pepite-v2", "pepite-v2.1"]) {
      const old = stored("old", { ruleVersion });
      const published = stored("published", { ruleVersion, isPepite: true });
      for (const versions of [closed, open]) {
        expect(isObsoleteEvaluation(old, versions)).toBe(true);
        expect(
          pickPendingSales(
            [online("old"), online("published")],
            [old, published],
            dates,
            versions,
            NOW,
          ),
        ).toEqual(["published", "old"]);
      }
    }
  });

  it("une évaluation « pepite-v1 » est réévaluée par le changement de version, pépites publiées en premier (n° 20 à 26)", () => {
    const closed = currentPepiteVersions({});
    const old = stored("old", { ruleVersion: "pepite-v1" });
    const published = stored("published", { ruleVersion: "pepite-v1", isPepite: true });
    expect(isObsoleteEvaluation(old, closed)).toBe(true);
    expect(
      pickPendingSales([online("old"), online("published")], [old, published], dates, closed, NOW),
    ).toEqual(["published", "old"]);
  });

  it("passe les pépites déjà publiées modifiées avant les ventes jamais évaluées", () => {
    const sales = [
      online("never", { updatedAt: AFTER }),
      online("published-modified", { updatedAt: AFTER }),
      online("published-price", { startingPriceEur: 90_000 }),
      online("published-stable"),
      online("modified-not-published", { updatedAt: AFTER }),
    ];
    const evaluations = [
      stored("published-modified", { isPepite: true }),
      stored("published-price", { isPepite: true }),
      stored("published-stable", { isPepite: true }),
      stored("modified-not-published"),
    ];

    expect(pickPendingSales(sales, evaluations, dates, VERSIONS, NOW)).toEqual([
      "published-modified",
      "published-price",
      "never",
      "modified-not-published",
    ]);
  });

  it("une pépite publiée dont l'annonce mentionne un droit partiel sort au premier passage", () => {
    const sales = [
      online("never", { updatedAt: AFTER }),
      online("published-stable"),
      online("published-partial"),
    ];
    const evaluations = [
      stored("published-stable", { isPepite: true }),
      stored("published-partial", { isPepite: true }),
    ];
    const partialRights = new Set(["published-partial"]);

    expect(pickPendingSales(sales, evaluations, dates, VERSIONS, NOW)).toEqual(["never"]);
    expect(
      pickPendingSales(sales, evaluations, dates, VERSIONS, NOW, new Map(), partialRights),
    ).toEqual(["published-partial", "never"]);
  });

  it("une pépite publiée sans donnée ou évaluée sous une autre version passe en premier", () => {
    const sales = [online("never", { updatedAt: AFTER }), online("missing"), online("obsolete")];
    const evaluations = [
      stored("missing", { isPepite: true, dataMissingSince: "2026-11-01T01:00:00.000Z" }),
      stored("obsolete", { isPepite: true, ruleVersion: "pepite-v0" }),
    ];
    expect(pickPendingSales(sales, evaluations, dates, VERSIONS, NOW)).toEqual([
      "missing",
      "obsolete",
      "never",
    ]);
  });

  it("n'actualise plus par ancienneté une évaluation non applicable d'une vente qui n'est plus à venir", () => {
    const OLD = "2026-09-01T00:00:00.000Z";
    const old = { evaluatedAt: "2026-10-01T00:00:00.000Z", status: "not_applicable" };
    const sales = [
      online("past", { status: "past", updatedAt: OLD }),
      online("elapsed", { saleDate: "2026-10-20T00:00:00.000Z", updatedAt: OLD }),
      online("still-upcoming", { updatedAt: OLD }),
    ];
    const evaluations = [
      stored("past", old),
      stored("elapsed", old),
      stored("still-upcoming", old),
    ];

    expect(pickPendingSales(sales, evaluations, dates, VERSIONS, NOW)).toEqual(["still-upcoming"]);
    // Une vente non applicable qui a changé (reportée, par exemple) est tout de même reprise.
    expect(
      pickPendingSales(
        [online("past", { status: "past", updatedAt: AFTER })],
        [stored("past", { ...old, evaluatedAt: EVALUATED })],
        dates,
        VERSIONS,
        NOW,
      ),
    ).toEqual(["past"]);
  });

  it("départage à égalité par identifiant", () => {
    expect(pickPendingSales([online("b"), online("a")], [], dates, VERSIONS, NOW)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("état stocké et stabilité", () => {
  it("reprend l'état stocké quelle que soit la version : un changement de version ne remet rien à zéro", () => {
    const expected = {
      isPepite: true,
      favorableStreak: 2,
      frozenAt: null,
      lastFavorableAt: "2026-10-31T08:00:00.000Z",
      dataMissingSince: null,
      inputStartingPriceEur: 80_000,
      ruleVersion: VERSIONS.rule,
    };
    const current = stored("a", {
      isPepite: true,
      favorableStreak: 2,
      lastFavorableAt: "2026-10-31T08:00:00.000Z",
    });
    expect(storedStateFor(current)).toEqual(expected);
    expect(storedStateFor({ ...current, ruleVersion: "pepite-v0" })).toEqual({
      ...expected,
      ruleVersion: "pepite-v0",
    });
    expect(storedStateFor(undefined)).toBeNull();
  });

  it("vente à venir : statut « upcoming » et date dans le futur", () => {
    expect(isUpcomingSale({ status: "upcoming", saleDate: FUTURE }, NOW)).toBe(true);
    expect(isUpcomingSale({ status: "upcoming", saleDate: "2026-10-01T00:00:00Z" }, NOW)).toBe(
      false,
    );
    expect(isUpcomingSale({ status: "upcoming", saleDate: null }, NOW)).toBe(false);
    expect(isUpcomingSale({ status: "postponed", saleDate: FUTURE }, NOW)).toBe(false);
  });
});

describe("lignes écrites", () => {
  it("une vente non applicable : sans lecture de la ligne, version et motif posés", () => {
    const row = buildNotApplicableRow(
      online("a", { status: "past" }),
      stored("a", { isPepite: true, firstPepiteAt: "2026-10-20T00:00:00.000Z" }),
      VERSIONS,
      NOW,
    );

    expect(row).toMatchObject({
      sale_id: "a",
      rule_version: VERSIONS.rule,
      engine_version: CEILING_ENGINE_VERSION,
      regime_version: null,
      status: "not_applicable",
      is_pepite: false,
      favorable_streak: 0,
      frozen_at: null,
      reason_codes: ["fail:sale_upcoming"],
      input_starting_price_eur: null,
      input_estimate_computed_at: null,
      evaluated_at: NOW.toISOString(),
      first_pepite_at: "2026-10-20T00:00:00.000Z",
    });
  });

  it("le détail privé porte le plafond, le prix probable, la fourchette, les parts et la cohorte", () => {
    const evaluation = favorableEvaluation();
    const details = pepiteDetails(
      evaluation,
      facts({
        scenarios: { reliability: "good", courtSample: 40, nationalSample: 900, band: 4 },
      }) as never,
    ) as Row;

    expect(details).toMatchObject({
      venueType: "notary",
      regime: "notary_online",
      referenceCeilingEur: 120_000,
      centralValueEur: 200_000,
      lowValueEur: 180_000,
      probablePriceEur: 80_000,
      multiplierKey: "start",
      costRatio: 0.48,
      occupancy: "libre",
      estimateReliability: "forte",
      estimateEffectiveSample: 12,
      scenarios: { reliability: "good", courtSample: 40, nationalSample: 900, band: 4 },
      favorable: true,
      holds: true,
      blocking: false,
    });
  });

  it("première date de pépite : posée à la publication, jamais effacée", () => {
    const evaluation = favorableEvaluation();
    const published = buildPepiteRow({
      saleId: "a",
      evaluation,
      stability: {
        isPepite: true,
        favorableStreak: 2,
        frozenAt: null,
        lastFavorableAt: NOW.toISOString(),
        dataMissingSince: null,
        codes: ["stab:entered"],
      },
      facts: facts() as never,
      stored: undefined,
      versions: VERSIONS,
      startingPriceEur: 80_000,
      now: NOW,
    });
    expect(published.first_pepite_at).toBe(NOW.toISOString());
    expect(published.reason_codes).toContain("stab:entered");

    const later = buildPepiteRow({
      saleId: "a",
      evaluation,
      stability: {
        isPepite: false,
        favorableStreak: 0,
        frozenAt: null,
        lastFavorableAt: null,
        dataMissingSince: null,
        codes: [],
      },
      facts: facts() as never,
      stored: stored("a", { firstPepiteAt: "2026-10-20T00:00:00.000Z" }),
      versions: VERSIONS,
      startingPriceEur: 80_000,
      now: NOW,
    });
    expect(later.first_pepite_at).toBe("2026-10-20T00:00:00.000Z");
  });

  it.each([0, -5_000, Number.NaN, null])(
    "une mise à prix de %s est stockée à null (la colonne exige un montant strictement positif)",
    (startingPriceEur) => {
      const row = buildPepiteRow({
        saleId: "a",
        evaluation: favorableEvaluation(),
        stability: {
          isPepite: false,
          favorableStreak: 1,
          frozenAt: null,
          lastFavorableAt: NOW.toISOString(),
          dataMissingSince: null,
          codes: ["stab:streak_1"],
        },
        facts: facts() as never,
        stored: undefined,
        versions: VERSIONS,
        startingPriceEur,
        now: NOW,
      });
      expect(row.input_starting_price_eur).toBeNull();
      expect(row.last_favorable_at).toBe(NOW.toISOString());
      expect(row.data_missing_since).toBeNull();
    },
  );
});

describe("runSalePepitesBatch", () => {
  it("fonction du mode absente : la passe échoue sans rien lire d'autre ni écrire", async () => {
    const failure = { code: "PGRST202", message: "Could not find the function" };
    db.modeError = failure;
    setSales(["a"]);

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toBe(failure);
    expect(db.touched).toEqual(["rpc:get_sale_pepite_mode"]);
    expect(db.upserts).toEqual([]);
  });

  it("table des évaluations absente : la passe échoue sans rien écrire", async () => {
    const failure = { code: "PGRST205", message: "Could not find the table" };
    db.storedError = failure;
    setSales(["a"]);

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toBe(failure);
    expect(db.upserts).toEqual([]);
    expect(db.fullReads).toEqual([]);
  });

  it("une table absente à l'écriture est une écriture refusée : la passe échoue", async () => {
    setSales(["a"]);
    db.upsertError = { code: "42P01", message: 'relation "auction_sale_pepites" does not exist' };

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toThrow(
      "Écriture refusée pour la vente a (code 42P01)",
    );
  });

  it("une autre erreur de lecture du mode lève (la passe est en panne)", async () => {
    db.modeError = { code: "XX000", message: "boom" };
    await expect(runSalePepitesBatch({ now: NOW })).rejects.toMatchObject({ message: "boom" });
  });

  it("mode « off » : rien n'est lu ni écrit", async () => {
    db.mode = "off";
    setSales(["a"]);

    const result = await runSalePepitesBatch({ now: NOW });

    expect(result).toMatchObject({ skipped: "mode_off", mode: "off", evaluated: 0 });
    expect(db.touched).toEqual(["rpc:get_sale_pepite_mode"]);
  });

  it("mode « shadow » : évalue, applique la stabilité et écrit", async () => {
    setSales(["new", "second"]);
    db.stored = [
      storedRow("second", { favorableStreak: 1, evaluatedAt: "2026-10-31T08:00:00.000Z" }),
    ];

    const result = await runSalePepitesBatch({ now: NOW });

    expect(result).toMatchObject({
      mode: "shadow",
      skipped: null,
      online: 2,
      pending: 2,
      evaluated: 2,
      favorable: 2,
      published: 1,
      failed: 0,
      remaining: 0,
    });
    const rows = Object.fromEntries(db.upserts.flat().map((row) => [row.sale_id as string, row]));
    // Première évaluation favorable : pas encore publiée.
    expect(rows.new).toMatchObject({ status: "pepite", is_pepite: false, favorable_streak: 1 });
    // Deuxième évaluation favorable consécutive : publiée.
    expect(rows.second).toMatchObject({
      status: "pepite",
      is_pepite: true,
      favorable_streak: 2,
      first_pepite_at: NOW.toISOString(),
      input_starting_price_eur: 80_000,
      input_estimate_computed_at: "2026-10-30T08:00:00.000Z",
      rule_version: "pepite-v1.3",
      engine_version: CEILING_ENGINE_VERSION,
    });
    expect(rows.second.reason_codes).toEqual(
      expect.arrayContaining(["pass:test_c_cost", "stab:entered"]),
    );
    expect(db.scenarioCalls.sort()).toEqual(["new", "second"]);
  });

  it("un changement de version ne remet pas la série à zéro : la vente est réévaluée aussitôt", async () => {
    setSales(["a"]);
    db.stored = [
      storedRow("a", {
        ruleVersion: "pepite-v0",
        favorableStreak: 1,
        lastFavorableAt: "2026-10-31T08:00:00.000Z",
      }),
    ];

    const result = await runSalePepitesBatch({ now: NOW });

    expect(result).toMatchObject({ evaluated: 1, published: 1 });
    expect(db.upserts.flat()[0]).toMatchObject({
      is_pepite: true,
      favorable_streak: 2,
      rule_version: VERSIONS.rule,
      last_favorable_at: NOW.toISOString(),
    });
  });

  it("une pépite publiée garde sa série et la date de sa dernière évaluation comptée", async () => {
    setSales(["a"]);
    const last = "2026-10-31T08:00:00.000Z";
    db.stored = [
      storedRow("a", {
        isPepite: true,
        favorableStreak: 2,
        lastFavorableAt: last,
        status: "pepite",
        ruleVersion: "pepite-v0",
      }),
    ];

    await runSalePepitesBatch({ now: NOW });

    expect(db.upserts.flat()[0]).toMatchObject({
      is_pepite: true,
      favorable_streak: 2,
      last_favorable_at: last,
      data_missing_since: null,
    });
  });

  it("sans ligne auction_sales (empreinte invérifiable), l'estimation est traitée comme absente", async () => {
    setSales(["with", "without"]);
    db.missingInputs.add("without");

    await runSalePepitesBatch({ now: NOW });

    expect(db.estimateArgs.get("with")).not.toBeNull();
    expect(db.estimateArgs.get("without")).toBeNull();
  });

  it("une ligne refusée par la base est isolée par moitiés : les autres sont écrites, l'erreur n'a pas de montant", async () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    setSales(ids);
    db.upsertRejects.add("d");

    const result = await runSalePepitesBatch({ now: NOW });

    expect(
      db.upserts
        .flat()
        .map((row) => row.sale_id)
        .sort(),
    ).toEqual(["a", "b", "c", "e", "f"]);
    expect(result).toMatchObject({ evaluated: 5, failed: 1 });
    expect(result.errors).toEqual(["Écriture refusée pour la vente d (code 23514)"]);
    // Le code d'erreur de la base est consigné, pas le montant de la contrainte refusée.
    expect(JSON.stringify(result)).not.toContain("80000");
  });

  it("une écriture bloquée par un verrou n'est pas coupée en deux : paquet différé puis réessayé une fois", async () => {
    setSales(["a", "b", "c", "d", "e", "f"]);
    db.busyUpserts = [true];

    const result = await runSalePepitesBatch({ now: NOW });

    // Un envoi bloqué, un seul réessai : pas de descente par moitiés (chaque niveau attendrait le délai).
    expect(db.upsertAttempts).toBe(2);
    expect(result).toMatchObject({ evaluated: 6, failed: 0, deferred: 0, errors: [] });
  });

  it("des ventes verrouillées pendant toute la passe : rien n'est écrit, la passe échoue (supervision)", async () => {
    setSales(["a", "b", "c"]);
    db.alwaysBusy = true;

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toThrow(
      /ventes verrouillées pendant toute la passe/,
    );
    // L'envoi initial et un seul réessai, jamais un nouvel essai par moitié.
    expect(db.upsertAttempts).toBe(2);
    expect(db.leaseCalls).toEqual(["claim_cron_lease", "release_cron_lease"]);
  });

  it("un paquet encore bloqué au réessai reste en attente : les autres sont écrites, la passe réussit", async () => {
    const ids = Array.from({ length: 201 }, (_, index) => `s${String(index).padStart(3, "0")}`);
    setSales(ids);
    // Paquet 1 bloqué, paquet 2 écrit, réessai du paquet 1 encore bloqué.
    db.busyUpserts = [true, false, true];

    const result = await runSalePepitesBatch({ now: NOW });

    expect(db.upsertAttempts).toBe(3);
    expect(result).toMatchObject({ evaluated: 1, failed: 0, deferred: 200, remaining: 200 });
    expect(result.errors).toEqual(["write_busy_200"]);
  });

  it("une ligne invalide reste isolée par moitiés, même si un autre paquet a été bloqué", async () => {
    setSales(["a", "b", "c", "d", "e", "f"]);
    db.upsertRejects.add("d");
    db.busyUpserts = [true];

    const result = await runSalePepitesBatch({ now: NOW });

    expect(result).toMatchObject({ evaluated: 5, failed: 1, deferred: 0 });
    expect(result.errors).toEqual(["Écriture refusée pour la vente d (code 23514)"]);
  });

  it("passé le délai d'écriture, plus aucun paquet n'est tenté : tout est différé", async () => {
    setSales(["a", "b"]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    // Le temps saute au-delà du délai d'écriture pendant les évaluations (lectures lentes).
    db.afterEvaluate = () => vi.setSystemTime(NOW.getTime() + SALE_PEPITES_WRITE_DEADLINE_MS + 1);

    try {
      await expect(runSalePepitesBatch({ now: NOW })).rejects.toThrow(/verrouillées/);
    } finally {
      vi.useRealTimers();
    }
    expect(db.upsertAttempts).toBe(0);
    expect(db.upserts).toEqual([]);
  });

  it("les ventes qui ne sont pas à venir sont « non applicables » sans lire leur ligne complète", async () => {
    setSales(["past"], { status: "past" });

    const result = await runSalePepitesBatch({ now: NOW });

    expect(result).toMatchObject({ evaluated: 1, notApplicable: 1, favorable: 0 });
    expect(db.fullReads).toEqual([]);
    expect(db.upserts.flat()[0]).toMatchObject({
      sale_id: "past",
      status: "not_applicable",
      is_pepite: false,
    });
  });

  it("une évaluation en échec n'empêche pas les autres, et la passe réussit sous 20 % d'échecs", async () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    setSales(ids);
    db.evaluateError.add("a");

    // 1 échec sur 6 (16,7 %) : la passe reste un succès, l'erreur est consignée sans montant.
    const result = await runSalePepitesBatch({ now: NOW });
    expect(result).toMatchObject({ evaluated: 5, failed: 1 });
    expect(result.errors).toEqual(["boom a"]);
    expect(
      db.upserts
        .flat()
        .map((row) => row.sale_id)
        .sort(),
    ).toEqual(["b", "c", "d", "e", "f"]);
  });

  it("échoue quand 20 % ou plus des évaluations tentées sont en échec", async () => {
    setSales(["a", "b", "c", "d", "e"]);
    db.evaluateError.add("a");

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toThrow(
      /partielle : 1 échec\(s\) sur 5/,
    );
  });

  it("échoue quand aucune évaluation n'a abouti", async () => {
    setSales(["a"]);
    db.readError = { message: "lecture impossible" };

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toThrow(
      /impossible : lecture impossible/,
    );
  });

  it("limite le lot et laisse le reste à la passe suivante", async () => {
    setSales(["a", "b", "c"]);

    const result = await runSalePepitesBatch({ now: NOW, limit: 2 });

    expect(result).toMatchObject({ pending: 3, evaluated: 2, remaining: 1 });
  });

  it("une pépite publiée au droit partiel mentionné passe avant une vente jamais évaluée", async () => {
    setSales(["never", "published"]);
    db.stored = [storedRow("published", { isPepite: true, evaluatedAt: NOW.toISOString() })];
    db.partialRights.add("published");

    const result = await runSalePepitesBatch({ now: NOW, limit: 1 });

    expect(result).toMatchObject({ pending: 2, evaluated: 1 });
    expect(db.fullReads).toEqual([["published"]]);
  });

  it("n'écrit que dans la table des pépites : ni événement, ni mesure d'audience", async () => {
    setSales(["a"]);

    await runSalePepitesBatch({ now: NOW });

    const writes = db.touched.filter((name) => name.startsWith("auction_sale_pepites"));
    expect(writes.length).toBeGreaterThan(0);
    for (const name of db.touched) {
      expect(name).not.toMatch(/product_events|bid_ceiling|events|analytics|feedback/i);
    }
    expect(db.upserts).toHaveLength(1);
  });

  it("ne met aucun montant dans le résultat de la passe ni dans ses erreurs", async () => {
    setSales(["a", "b"]);
    db.evaluateError.add("a");
    // Un seul échec sur deux dépasse le seuil : on lit l'erreur levée, qui ne doit pas porter de montant.
    let message = "";
    try {
      await runSalePepitesBatch({ now: NOW });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toMatch(/\d{5,}/);

    db.evaluateError.clear();
    const result = await runSalePepitesBatch({ now: NOW });
    expect(JSON.stringify(result)).not.toMatch(/\d{5,}/);
  });
});

describe("pickPendingSales : verdict d'inondation (règle v2)", () => {
  const dates = new Map<string, string | null>();

  it("une pépite publiée dont le verdict d'inondation est plus récent que l'évaluation passe en priorité 0", () => {
    const sales = [online("never"), online("published-flood"), online("plain-flood")];
    const evaluations = [stored("published-flood", { isPepite: true }), stored("plain-flood")];
    const floodChangedAt = new Map([
      ["published-flood", AFTER],
      ["plain-flood", AFTER],
    ]);
    expect(pickPendingSales(sales, evaluations, dates, VERSIONS, NOW, floodChangedAt)).toEqual([
      "published-flood",
      "never",
      "plain-flood",
    ]);
  });

  it("un verdict plus ancien que l'évaluation, ou absent, ne change rien", () => {
    const floodChangedAt = new Map<string, string | null>([
      ["a", BEFORE],
      ["b", null],
    ]);
    expect(
      pickPendingSales(
        [online("a"), online("b")],
        [stored("a", { isPepite: true }), stored("b", { isPepite: true })],
        dates,
        VERSIONS,
        NOW,
        floodChangedAt,
      ),
    ).toEqual([]);
  });
});

describe("runSalePepitesBatch : un seul traitement à la fois (bail)", () => {
  it("rend le bail à la fin de la passe", async () => {
    setSales(["a"]);
    await runSalePepitesBatch({ now: NOW });
    expect(db.leaseCalls).toEqual(["claim_cron_lease", "release_cron_lease"]);
  });

  it("une seconde passe simultanée rend « busy » sans rien lire ni écrire ni rendre", async () => {
    setSales(["a"]);
    db.lease = "held";

    const result = await runSalePepitesBatch({ now: NOW });

    expect(result).toMatchObject({ skipped: "busy", evaluated: 0, pending: 0, deferred: 0 });
    expect(db.touched).toEqual([]);
    expect(db.upserts).toEqual([]);
    expect(db.leaseCalls).toEqual(["claim_cron_lease"]);
  });

  it("rend le bail même quand la passe échoue", async () => {
    setSales(["a"]);
    db.readError = { message: "lecture impossible" };

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toThrow();
    expect(db.leaseCalls).toEqual(["claim_cron_lease", "release_cron_lease"]);
  });

  it("fonction de bail absente : la passe ne tourne pas sans verrou, elle échoue sans rien lire", async () => {
    setSales(["a"]);
    db.lease = "missing";

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toThrow();
    expect(db.leaseCalls).toEqual(["claim_cron_lease"]);
    expect(db.touched).not.toContain("rpc:get_sale_pepite_mode");
    expect(db.upserts).toEqual([]);
  });
});

describe("runSalePepitesBatch : lecture des ventes en ligne", () => {
  it("lit les ventes à venir par curseur sur l'identifiant, filtrées par statut dans la base", async () => {
    const ids = Array.from({ length: 1500 }, (_, index) => `s${String(index).padStart(5, "0")}`);
    setSales(ids);

    const result = await runSalePepitesBatch({ now: NOW, limit: 1 });

    const upcoming = db.onlineReads.filter((read) => !read.notUpcoming);
    expect(upcoming).toHaveLength(2);
    expect(upcoming.every((read) => read.status === "upcoming")).toBe(true);
    expect(upcoming[0].after).toBeNull();
    expect(upcoming[1].after).toBe("s00999");
    expect(result.online).toBe(1500);
  });

  it("les rares ventes en ligne qui ne sont pas à venir sont lues à part et restent « non applicables »", async () => {
    setSales(["a"]);
    db.online.push({
      id: "z-unknown",
      updated_at: BEFORE,
      status: "unknown",
      sale_date: FUTURE,
      sale_venue_type: "notary",
      starting_price_eur: 80_000,
    });
    db.stored = [
      storedRow("z-unknown", { isPepite: true, status: "pepite", dataMissingSince: BEFORE }),
    ];

    const result = await runSalePepitesBatch({ now: NOW });

    expect(db.onlineReads.some((read) => read.notUpcoming)).toBe(true);
    expect(result.online).toBe(2);
    expect(db.upserts.flat().find((row) => row.sale_id === "z-unknown")).toMatchObject({
      status: "not_applicable",
      is_pepite: false,
    });
  });
});

describe("runSalePepitesBatch : interrupteur de la règle pepite-v2", () => {
  const POSITION = {
    latitude: 47.399,
    longitude: 0.689,
    location_precision: "address",
    quality_flags: [],
  };

  function setPositioned(ids: string[]) {
    setSales(ids);
    db.online = db.online.map((row) => ({ ...row, ...POSITION }));
  }

  function floodRow(saleId: string, overrides: Row = {}): Row {
    return {
      sale_id: saleId,
      verdict: "exposed",
      derive_version: FLOOD_DERIVE_VERSION,
      position_key: floodPositionKey({
        latitude: POSITION.latitude,
        longitude: POSITION.longitude,
        precision: "address",
        flags: [],
        communeInsee: null,
      }),
      commune_insee: null,
      observed_at: "2026-10-20T08:00:00.000Z",
      attempted_at: "2026-10-20T08:00:00.000Z",
      failure_count: 0,
      ppri_checked: true,
      map_date: "2013-12-18",
      verdict_changed_at: "2026-10-20T08:00:00.000Z",
      ...overrides,
    };
  }

  it("fermé (défaut) : la règle appliquée est pepite-v1.3 et la table d'inondation n'est jamais lue", async () => {
    setPositioned(["a"]);
    const result = await runSalePepitesBatch({ now: NOW });

    expect(result).toMatchObject({ ruleVersion: "pepite-v1.3", evaluated: 1, floodVerdicts: null });
    expect(db.touched).not.toContain("auction_sale_flood_risk");
    // La table des communes est lue par lot (code DVF du marché local), jamais en entier pour l'inondation.
    expect(db.floodArgs.get("a")?.ruleVersion).toBe("pepite-v1.3");
    expect(db.upserts.flat()[0]).toMatchObject({ rule_version: "pepite-v1.3" });
    expect((db.upserts.flat()[0].details as Row).flood).toBeNull();
  });

  it("fermé : un verdict élevé stocké ne change rien (aucun résultat de la v1 ne bouge)", async () => {
    setPositioned(["a"]);
    db.floodRows = [floodRow("a", { verdict: "high" })];
    const result = await runSalePepitesBatch({ now: NOW });
    expect(result.floodVerdicts).toBeNull();
    expect(db.floodArgs.get("a")?.flood).toMatchObject({ verdict: "unknown" });
  });

  it("ouvert : la règle appliquée est pepite-v2.2, le verdict stocké est lu et gardé dans le détail", async () => {
    vi.stubEnv("PEPITE_RULE_V2_ENABLED", "true");
    setPositioned(["a"]);
    db.floodRows = [floodRow("a")];

    const result = await runSalePepitesBatch({ now: NOW });

    expect(result).toMatchObject({
      ruleVersion: "pepite-v2.2",
      evaluated: 1,
      floodVerdicts: { exposed: 1, high: 0, none_found: 0, no_signal: 0, unknown: 0 },
    });
    expect(db.floodArgs.get("a")).toEqual({
      ruleVersion: "pepite-v2.2",
      flood: {
        verdict: "exposed",
        observedAt: "2026-10-20T08:00:00.000Z",
        mapDate: "2013-12-18",
        ppriChecked: true,
      },
    });
    const row = db.upserts.flat()[0];
    expect(row.rule_version).toBe("pepite-v2.2");
    // Le détail ne garde que le verdict, deux dates et le drapeau des PPRi : ni coordonnée, ni commune.
    expect((row.details as Row).flood).toEqual({
      verdict: "exposed",
      observedAt: "2026-10-20T08:00:00.000Z",
      mapDate: "2013-12-18",
      ppriChecked: true,
    });
    expect(JSON.stringify(row.details)).not.toMatch(/47\.39|0\.689/);
  });

  it("ouvert : un verdict dont le périmètre des PPRi n'a pas été lu est gardé avec son drapeau dans le détail", async () => {
    vi.stubEnv("PEPITE_RULE_V2_ENABLED", "true");
    setPositioned(["unread"]);
    db.floodRows = [floodRow("unread", { verdict: "none_found", ppri_checked: false })];

    const result = await runSalePepitesBatch({ now: NOW });

    expect(db.floodArgs.get("unread")).toMatchObject({
      flood: { verdict: "none_found", ppriChecked: false },
    });
    expect(result.floodVerdicts?.none_found).toBe(1);
    const row = db.upserts.flat()[0];
    expect((row.details as Row).flood).toMatchObject({ verdict: "none_found", ppriChecked: false });
    // La décision d'entrée (« contrôlé » manquant) est celle de la règle, testée dans pepite-input.test.ts.
  });

  it("ouvert : un verdict d'une autre position, expiré ou absent compte pour inconnu (jamais une panne)", async () => {
    vi.stubEnv("PEPITE_RULE_V2_ENABLED", "1");
    setPositioned(["moved", "expired", "none"]);
    db.floodRows = [
      floodRow("moved", { position_key: "point:address:0000000000000000" }),
      floodRow("expired", { observed_at: "2026-04-01T08:00:00.000Z" }),
    ];

    const result = await runSalePepitesBatch({ now: NOW });

    expect(result.floodVerdicts).toMatchObject({ unknown: 3 });
    expect(result.failed).toBe(0);
  });

  it("ouvert : sans la table d'inondation, la passe échoue sans rien écrire", async () => {
    vi.stubEnv("PEPITE_RULE_V2_ENABLED", "true");
    setPositioned(["a"]);
    db.floodRows = null;

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toMatchObject({ code: "PGRST205" });
    expect(db.upserts).toEqual([]);
  });

  it("ouvert : sans la table des communes, même échec", async () => {
    vi.stubEnv("PEPITE_RULE_V2_ENABLED", "true");
    setPositioned(["a"]);
    db.communeRows = null;
    await expect(runSalePepitesBatch({ now: NOW })).rejects.toMatchObject({ code: "PGRST205" });
    expect(db.upserts).toEqual([]);
  });

  it("ouvert : une pépite publiée dont le verdict a changé après son évaluation est refaite avant les autres", async () => {
    vi.stubEnv("PEPITE_RULE_V2_ENABLED", "true");
    setPositioned(["fresh", "published"]);
    db.stored = [
      storedRow("published", {
        ruleVersion: "pepite-v2.2",
        isPepite: true,
        favorableStreak: 2,
        status: "pepite",
        evaluatedAt: EVALUATED,
      }),
      storedRow("fresh", { ruleVersion: "pepite-v2.2", evaluatedAt: EVALUATED }),
    ];
    db.floodRows = [floodRow("published", { verdict_changed_at: AFTER })];

    const result = await runSalePepitesBatch({ now: NOW, limit: 1 });

    expect(result.evaluated).toBe(1);
    expect(db.upserts.flat()[0].sale_id).toBe("published");
  });
});

describe("n° 21 : gel à J-7, les détails de l'évaluation publiée ne sont pas réécrits", () => {
  const FROZEN_SALE = new Date(NOW.getTime() + 5 * 86_400_000).toISOString();
  const published = (overrides: Partial<StoredEvaluation> = {}) =>
    storedRow("a", {
      status: "pepite",
      isPepite: true,
      favorableStreak: 2,
      lastFavorableAt: "2026-10-30T00:00:00.000Z",
      frozenAt: "2026-10-31T00:00:00.000Z",
      evaluatedAt: "2026-10-31T06:00:00.000Z",
      ...overrides,
    });
  // Ce que l'évaluation qui a publié la vente avait écrit : 7 ventes sur 10 sous le plafond.
  const publishedEvaluation = () => {
    const base = favorableEvaluation();
    return {
      ...base,
      regime: "tribunal" as const,
      metrics: { ...base.metrics, chanceShare: 0.75, chanceAtLeast: false, costRatio: 0.57 },
    };
  };
  const degraded = () => {
    const evaluation = publishedEvaluation();
    return {
      ...evaluation,
      status: "not_pepite" as const,
      favorable: false,
      holds: false,
      passed: evaluation.passed.filter((id) => id !== "test_c_cost"),
      missed: ["test_b_chance" as const],
      holdMissed: ["test_b_chance" as const],
      metrics: { ...evaluation.metrics, chanceShare: 0.5 },
    };
  };
  const arrange = (evaluation: PepiteEvaluation) => {
    setSales(["a"]);
    db.fullRows = new Map([["a", { id: "a", sale_date: FROZEN_SALE, tribunal_code: null }]]);
    db.online = db.online.map((row) => ({ ...row, sale_date: FROZEN_SALE }));
    db.stored = [published()];
    db.storedDetails.set("a", {
      details: pepiteDetails(publishedEvaluation(), facts() as never),
      reason_codes: ["pass:test_b_chance", "pass:test_c_cost", "stab:entered"],
    });
    // L'évaluation du jour est faite avec la version appliquée, comme `evaluateSaleForPepite(…, versions.rule)`.
    db.evaluations.set("a", {
      evaluation: { ...evaluation, ruleVersion: VERSIONS.rule },
      facts: facts({ saleDate: FROZEN_SALE }),
    });
  };

  it("ne garde pas les détails d'une évaluation stockée sous une autre version de la règle : réévaluée aux seuils de sortie", async () => {
    arrange(degraded());
    db.stored = [published({ ruleVersion: "pepite-v1.2" })];

    await runSalePepitesBatch({ now: NOW });

    const row = db.upserts.flat()[0];
    expect(row).toMatchObject({ rule_version: VERSIONS.rule, is_pepite: false, frozen_at: null });
    expect(row.details).not.toEqual(db.storedDetails.get("a")!.details);
    expect(row.reason_codes).not.toContain("stab:frozen");
  });

  it("garde les détails et les motifs publiés, met à jour la date d'évaluation, et lit une fiche cohérente", async () => {
    arrange(degraded());

    const result = await runSalePepitesBatch({ now: NOW });

    expect(result).toMatchObject({ evaluated: 1, failed: 0 });
    const row = db.upserts.flat()[0];
    expect(row).toMatchObject({
      sale_id: "a",
      is_pepite: true,
      status: "pepite",
      evaluated_at: NOW.toISOString(),
      frozen_at: "2026-10-31T00:00:00.000Z",
    });
    expect(row.details).toEqual(db.storedDetails.get("a")!.details);
    expect(row.reason_codes).toEqual([
      "pass:test_b_chance",
      "pass:test_c_cost",
      "stab:entered",
      "stab:frozen",
    ]);
    // Rendu : la fiche lit l'évaluation publiée, pas la dégradation (aucun « 5 sur 10 » à côté de « 70 % »).
    const details = row.details as Record<string, unknown>;
    const criteria = pepiteCriteriaViews(
      row.reason_codes as string[],
      (details.holdMissed as string[]) ?? [],
      "tribunal",
    );
    expect(criteria.every((criterion) => criterion.state === "pass")).toBe(true);
    const view = pepiteDetailView(details, row.evaluated_at as string, criteria);
    // La valeur mesurée (75 %) est celle de l'évaluation publiée : jamais 50 % à côté du seuil de 70 %.
    expect(view?.condition).toContain("75 % ont été adjugées");
    expect(view?.condition).toContain("Le critère est rempli à partir de 70 %");
    expect(view?.condition).not.toContain("50 %");
  });

  it("hors gel, l'évaluation du jour est écrite (détails compris)", async () => {
    arrange(degraded());
    db.fullRows = new Map([["a", { id: "a", sale_date: FUTURE, tribunal_code: null }]]);
    db.online = db.online.map((row) => ({ ...row, sale_date: FUTURE }));

    await runSalePepitesBatch({ now: NOW });

    const row = db.upserts.flat()[0];
    expect((row.details as Record<string, unknown>).chanceShare).toBe(0.5);
    expect(row.reason_codes).toContain("fail:test_b_chance");
  });

  it("gel puis porte de qualité manquée : la pépite sort, l'évaluation du jour est écrite et la fiche n'affiche rien", async () => {
    const base = publishedEvaluation();
    arrange({
      ...base,
      status: "not_pepite",
      favorable: false,
      holds: false,
      frozenQualityMissed: true,
      passed: base.passed.filter((id) => id !== "public_gap_gate"),
      missed: ["public_gap_gate"],
      holdMissed: ["public_gap_gate"],
    });

    await runSalePepitesBatch({ now: NOW });

    const row = db.upserts.flat()[0];
    expect(row).toMatchObject({ is_pepite: false, frozen_at: null });
    expect(row.reason_codes).toEqual(
      expect.arrayContaining(["fail:public_gap_gate", "stab:exit_quality"]),
    );
    expect((row.details as Record<string, unknown>).holds).toBe(false);
  });
});

describe("n° 24 : l'évaluation d'avant l'audience est gardée jusqu'à l'instantané", () => {
  const AUDIENCE = "2026-11-02T10:00:00.000Z";
  const AFTER_AUDIENCE = new Date("2026-11-02T10:35:00.000Z");
  const BEFORE_AUDIENCE = new Date("2026-11-02T08:35:00.000Z");
  const dates = new Map<string, string | null>();

  it("keepsLastEvaluation : date passée, statut encore « à venir » et évaluation utile", () => {
    const sale = { status: "upcoming", saleDate: AUDIENCE };
    expect(keepsLastEvaluation(sale, { status: "pepite" }, AFTER_AUDIENCE)).toBe(true);
    expect(keepsLastEvaluation(sale, { status: "not_pepite" }, AFTER_AUDIENCE)).toBe(true);
    // Rien à garder : pas d'évaluation, ou déjà « non applicable ».
    expect(keepsLastEvaluation(sale, undefined, AFTER_AUDIENCE)).toBe(false);
    expect(keepsLastEvaluation(sale, { status: "not_applicable" }, AFTER_AUDIENCE)).toBe(false);
    // Audience à venir, ou statut sorti de « à venir » : l'instantané est pris ou ne se prendra plus.
    expect(keepsLastEvaluation(sale, { status: "pepite" }, BEFORE_AUDIENCE)).toBe(false);
    expect(
      keepsLastEvaluation({ ...sale, status: "past" }, { status: "pepite" }, AFTER_AUDIENCE),
    ).toBe(false);
    expect(
      keepsLastEvaluation(
        { status: "upcoming", saleDate: null },
        { status: "pepite" },
        AFTER_AUDIENCE,
      ),
    ).toBe(false);
  });

  it("séquence audience, lot, instantané : l'instantané lit la dernière évaluation, pas « non applicable »", async () => {
    setSales(["a"], { saleDate: AUDIENCE });
    const lastEvaluation = storedRow("a", {
      status: "pepite",
      isPepite: true,
      favorableStreak: 2,
      evaluatedAt: "2026-11-02T07:35:00.000Z",
    });
    db.stored = [lastEvaluation];
    // L'instantané (déclencheur du passage de statut) lit la ligne telle qu'elle est à cet instant.
    const snapshotAt = () => structuredClone(db.stored[0]);

    // 1. Avant l'audience : rien à refaire.
    expect(await runSalePepitesBatch({ now: BEFORE_AUDIENCE })).toMatchObject({
      evaluated: 0,
      pending: 0,
    });

    // 2. L'audience est passée, le pipeline n'a pas encore changé le statut : le lot ne réécrit rien.
    const lot = await runSalePepitesBatch({ now: AFTER_AUDIENCE });
    expect(lot).toMatchObject({ evaluated: 0, pending: 0, notApplicable: 0, failed: 0 });
    expect(db.upserts).toEqual([]);

    // 3. Le pipeline passe la vente à « past » : l'instantané lit la dernière évaluation avant l'audience.
    const snapshot = snapshotAt();
    expect(snapshot).toMatchObject({ status: "pepite", is_pepite: true });

    // 4. Le lot suivant (l'évaluation a plus de 24 h) voit une vente « past » : « non applicable » peut être écrit, l'instantané est pris.
    db.online = db.online.map((row) => ({ ...row, status: "past" }));
    const after = await runSalePepitesBatch({
      now: new Date(AFTER_AUDIENCE.getTime() + 25 * 3_600_000),
    });
    expect(after).toMatchObject({ notApplicable: 1 });
    expect(db.upserts.flat()[0]).toMatchObject({ status: "not_applicable", is_pepite: false });
  });

  describe("pépite publiée, encore au catalogue après sa date", () => {
    const published = (id: string) =>
      storedRow(id, {
        status: "pepite",
        isPepite: true,
        favorableStreak: 2,
        evaluatedAt: "2026-11-02T07:35:00.000Z",
      });
    const blocked = (): PepiteEvaluation => ({
      ...favorableEvaluation(),
      status: "not_pepite",
      favorable: false,
      holds: false,
      blocking: true,
      missed: ["no_valuation_conflict"],
      holdMissed: ["no_valuation_conflict"],
    });
    const arrange = (ids: string[]) => {
      setSales(ids, { saleDate: AUDIENCE });
      db.fullRows = new Map(
        ids.map((id) => [id, { id, sale_date: AUDIENCE, tribunal_code: null }]),
      );
    };

    it("sort quand un signal bloquant apparaît, avec son motif", async () => {
      arrange(["a"]);
      db.stored = [published("a")];
      db.evaluations.set("a", { evaluation: blocked(), facts: facts() });

      const result = await runSalePepitesBatch({ now: AFTER_AUDIENCE });

      expect(result).toMatchObject({ evaluated: 1, published: 0, remaining: 0 });
      const [row] = db.upserts.flat();
      expect(row).toMatchObject({ sale_id: "a", is_pepite: false, status: "not_pepite" });
      expect(row.reason_codes).toContain("stab:exit_blocking");
      // Lue comme une vente encore à venir : sans cela, la règle répond « non applicable », sans signal.
      expect(db.nowArgs.get("a")!.getTime()).toBeLessThan(Date.parse(AUDIENCE));
    });

    it("sans signal bloquant, rien n'est réécrit : ni prolongée, ni sortie pour un seuil", async () => {
      arrange(["a", "b"]);
      db.stored = [published("a"), published("b")];
      db.evaluations.set("b", {
        evaluation: {
          ...favorableEvaluation(),
          status: "not_pepite",
          favorable: false,
          holds: false,
        },
        facts: facts(),
      });

      const result = await runSalePepitesBatch({ now: AFTER_AUDIENCE });

      expect(db.nowArgs.size).toBe(2);
      expect(db.upserts).toEqual([]);
      expect(result).toMatchObject({ evaluated: 0, remaining: 0, failed: 0 });
    });

    it("une vente qui n'était pas une pépite n'est pas relue : aucune n'est créée après la date", async () => {
      arrange(["a"]);
      db.stored = [
        storedRow("a", {
          favorableStreak: 1,
          lastFavorableAt: "2026-11-01T00:00:00.000Z",
          evaluatedAt: "2026-11-01T00:00:00.000Z",
        }),
      ];

      await runSalePepitesBatch({ now: AFTER_AUDIENCE });

      expect(db.fullReads).toEqual([]);
      expect(db.upserts).toEqual([]);
    });
  });

  it("pickPendingSales ne reprend pas, tour après tour, une vente dont on garde l'évaluation", () => {
    const sale = online("a", { saleDate: AUDIENCE, updatedAt: "2026-11-02T10:20:00.000Z" });
    const evaluation = stored("a", {
      status: "pepite",
      isPepite: true,
      ruleVersion: "pepite-v1",
      evaluatedAt: "2026-11-02T07:35:00.000Z",
    });
    expect(pickPendingSales([sale], [evaluation], dates, VERSIONS, AFTER_AUDIENCE)).toEqual([]);
  });
});

describe("n° 30 : obsolescence par clé de régime", () => {
  const versions = {
    ...VERSIONS,
    regimes: ["R.1", "R.3"],
    regimeByKey: { notary_auction: "R.1", notary_online: "R.3" },
  };

  it("compare la version stockée à celle du régime de la vente, pas à toutes les versions", () => {
    const online = stored("a", { regimeKey: "notary_online", regimeVersion: "R.1" });
    // « R.1 » existe, mais c'est la version de la vente à la bougie : l'évaluation de la vente interactive est obsolète.
    expect(isObsoleteEvaluation(online, versions)).toBe(true);
    expect(isObsoleteEvaluation({ ...online, regimeVersion: "R.3" }, versions)).toBe(false);
    expect(
      isObsoleteEvaluation(
        stored("b", { regimeKey: "notary_auction", regimeVersion: "R.1" }),
        versions,
      ),
    ).toBe(false);
  });

  it("sans clé de régime lisible, retombe sur la liste des versions", () => {
    expect(
      isObsoleteEvaluation(stored("a", { regimeKey: null, regimeVersion: "R.1" }), versions),
    ).toBe(false);
    expect(
      isObsoleteEvaluation(stored("a", { regimeKey: null, regimeVersion: "R.9" }), versions),
    ).toBe(true);
    expect(
      isObsoleteEvaluation(
        stored("a", { regimeKey: "regime_futur", regimeVersion: "R.1" }),
        versions,
      ),
    ).toBe(false);
  });

  it("un seul régime qui change ne rend obsolètes que ses évaluations", () => {
    const next = {
      ...versions,
      regimeByKey: { notary_auction: "R.1", notary_online: "R.4" },
      regimes: ["R.1", "R.4"],
    };
    const auction = stored("a", { regimeKey: "notary_auction", regimeVersion: "R.1" });
    const onlineSale = stored("b", { regimeKey: "notary_online", regimeVersion: "R.3" });
    expect(isObsoleteEvaluation(auction, next)).toBe(false);
    expect(isObsoleteEvaluation(onlineSale, next)).toBe(true);
  });

  it("les versions de régime de l'application sont uniques et lues par clé", () => {
    const current = currentPepiteVersions({});
    const values = Object.values(current.regimeByKey ?? {});
    expect(values.length).toBeGreaterThanOrEqual(3);
    expect(new Set(values).size).toBe(values.length);
    expect(Object.keys(current.regimeByKey ?? {})).toEqual(
      expect.arrayContaining(["tribunal", "notary_auction", "notary_online"]),
    );
  });
});

describe("n° 25 : version du modèle de valeur et moteur de l'estimation dans la pépite", () => {
  it("écrit la version du modèle et le moteur de l'estimation lue, et le détail de la mesure", async () => {
    setSales(["a"]);

    await runSalePepitesBatch({ now: NOW });

    const row = db.upserts.flat()[0];
    expect(row).toMatchObject({
      estimate_model_version: "model-2026-10",
      estimate_engine_kind: "hybrid_lightgbm",
      input_estimate_computed_at: "2026-10-30T08:00:00.000Z",
    });
    expect(row.details).toMatchObject({ feesDefault: false });
    expect(row.details).toHaveProperty("chanceSample");
    expect(row.details).toHaveProperty("chanceWilsonLow");
  });

  it("une vente sans estimation garde ces colonnes nulles", () => {
    const row = buildPepiteRow({
      saleId: "a",
      evaluation: favorableEvaluation(),
      stability: {
        isPepite: false,
        favorableStreak: 0,
        frozenAt: null,
        lastFavorableAt: null,
        dataMissingSince: null,
        codes: [],
      },
      facts: null,
      stored: undefined,
      versions: VERSIONS,
      startingPriceEur: 80_000,
      now: NOW,
    });
    expect(row.estimate_model_version).toBeNull();
    expect(row.estimate_engine_kind).toBeNull();
  });

  it("une colonne de version inconnue de la base est un refus : jamais d'écriture sans ces colonnes", async () => {
    setSales(["a", "b"]);
    db.legacyColumns = true;

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toThrow(
      "Écriture refusée pour la vente a (code PGRST204)",
    );
    expect(db.upserts).toEqual([]);
  });
});

describe("pepite-v1.3 : lectures complémentaires du lot et détails stockés", () => {
  function setV12Sale(id: string) {
    setSales([id]);
    db.fullRows.set(id, {
      id,
      sale_date: FUTURE,
      tribunal_code: null,
      source_url: `https://source.example/${id}`,
      property_type: "apartment",
    });
  }

  /** Une vente en vente notariale interactive qui remplit tous les critères de la v1.2. */
  function v12Input(overrides: Record<string, unknown> = {}) {
    return {
      regime: "notary_online" as const,
      upcoming: true,
      startingPriceEur: 80_000,
      estimate: {
        actionable: true,
        reliability: "forte",
        effectiveSampleSize: 12,
        surfaceEstimated: false,
        publicGatePassed: true,
        centralValueEur: 200_000,
        lowValueEur: 180_000,
      },
      ceiling: {
        available: true,
        referenceEur: 120_000,
        totalCostAt: (price: number) => price * 1.2,
      },
      scenarios: null,
      signals: {
        landOrMixed: false,
        occupancy: "libre" as const,
        degradedCondition: false,
        valuationConflict: false,
        aiBlocked: false,
        verificationConflict: false,
        probableDuplicate: false,
        unqualifiedRisks: false,
        coproDistress: false,
      },
      flood: { verdict: "none_found" as const, ppriChecked: true },
      habitableSurfaceM2: 60,
      ...overrides,
    };
  }

  it("lit par lot le DPE de l'ADEME et de l'annonce, les pièces terminées, le code commune DVF et l'agrégat de marché", async () => {
    setV12Sale("a");
    db.listingDpe.set("a", "G");
    db.piecesDpe.set("a", "F");
    db.dpeRows = [
      {
        source_url: "https://source.example/a",
        diagnostic_number: "2026A1",
        dpe_class: "E",
        established_at: "2025-02-01",
        confidence: 0.92,
        property_type: "maison",
      },
    ];
    db.readingRows = [
      {
        sale_id: "a",
        status: "completed",
        points: [
          {
            theme: "copropriete",
            importance: "alerte",
            title: "Plan de sauvegarde",
            quote: "La copropriété est sous plan de sauvegarde.",
            page: 4,
          },
        ],
        documents: [],
        generated_at: "2026-10-30T00:00:00.000Z",
        input_truncated: false,
      },
    ];
    db.communeRows = [{ sale_id: "a", commune_insee: "75056", arrondissement_insee: "75111" }];
    db.marketRows = [
      {
        insee_code: "75111",
        property_type: "Appartement",
        reference_year: 2025,
        sales_12_months: 310,
        median_recent_eur_m2: 10_200,
        median_baseline_eur_m2: 10_900,
        sales_recent_year: 300,
        sales_baseline_year: 290,
      },
      // Une autre commune et un autre type : jamais attribués à cette vente.
      {
        insee_code: "33063",
        property_type: "Appartement",
        reference_year: 2025,
        sales_12_months: 1,
        sales_recent_year: 1,
        sales_baseline_year: 1,
      },
      {
        insee_code: "75111",
        property_type: "Maison",
        reference_year: 2025,
        sales_12_months: 9,
        sales_recent_year: 3,
        sales_baseline_year: 2,
      },
    ];

    const result = await runSalePepitesBatch({ now: NOW });

    expect(result).toMatchObject({ evaluated: 1, failed: 0, ruleVersion: "pepite-v1.3" });
    expect(db.touched).toEqual(
      expect.arrayContaining([
        "auction_sale_dpe_matches",
        "auction_document_readings",
        "auction_sale_communes",
        "rpc:get_commune_market_trends",
      ]),
    );
    const read = db.v12Args.get("a") as {
      dpeDiagnostics: Array<{ dpeClass: string; confidence: number }>;
      listingDpeClass: unknown;
      extractedDpeClass: unknown;
      readingPoints: Array<{ theme: string; title: string }> | null;
      marketAggregates: Record<string, unknown>;
      rent: unknown;
    };
    expect(read.dpeDiagnostics).toMatchObject([
      { dpeClass: "E", confidence: 0.92, propertyType: "maison" },
    ]);
    expect(read.listingDpeClass).toBe("G");
    expect(read.extractedDpeClass).toBe("F");
    expect(read.readingPoints).toMatchObject([
      { theme: "copropriete", title: "Plan de sauvegarde" },
    ]);
    // L'arrondissement prime sur la commune (DVF écrit 75111, pas 75056).
    expect(read.marketAggregates.Appartement).toEqual({
      referenceYear: 2025,
      sales12Months: 310,
      medianRecentEurM2: 10_200,
      medianBaselineEurM2: 10_900,
      salesRecentYear: 300,
      salesBaselineYear: 290,
    });
    expect(read.marketAggregates.Maison).toMatchObject({ sales12Months: 9 });
    expect(read.rent).toBeNull();
  });

  it("ne tient pas compte d'une lecture de pièces non terminée, et rend des lectures vides sans donnée", async () => {
    setV12Sale("a");
    db.readingRows = [
      {
        sale_id: "a",
        status: "failed",
        points: [
          {
            theme: "copropriete",
            importance: "alerte",
            title: "Carence",
            quote: "carence",
            page: 1,
          },
        ],
        documents: [],
        generated_at: null,
        input_truncated: false,
      },
    ];

    await runSalePepitesBatch({ now: NOW });

    expect(db.v12Args.get("a")).toMatchObject({
      dpeDiagnostics: [],
      listingDpeClass: null,
      extractedDpeClass: null,
      readingPoints: null,
      marketAggregates: {},
    });
    // Sans code commune, la fonction de marché n'est pas appelée.
    expect(db.touched).not.toContain("rpc:get_commune_market_trends");
  });

  it("une fonction d'agrégat absente fait échouer le lot : jamais prise pour « aucun agrégat »", async () => {
    setV12Sale("a");
    db.communeRows = [{ sale_id: "a", commune_insee: "33063", arrondissement_insee: null }];
    db.marketError = { code: "PGRST202", message: "Could not find the function" };

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toThrow(
      "Évaluation des pépites impossible",
    );
    expect(db.upserts).toEqual([]);
  });

  it("une erreur de lecture du marché fait échouer le lot, sans écrire d'évaluation", async () => {
    setV12Sale("a");
    db.communeRows = [{ sale_id: "a", commune_insee: "33063", arrondissement_insee: null }];
    db.marketError = { code: "57014", message: "statement timeout" };

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toThrow(
      "Évaluation des pépites impossible",
    );
    expect(db.upserts).toEqual([]);
  });

  it("une erreur de lecture du DPE fait échouer le lot : un DPE non lu ne passe pas pour un DPE inconnu", async () => {
    setV12Sale("a");
    db.dpeError = { code: "XX000", message: "boom" };

    await expect(runSalePepitesBatch({ now: NOW })).rejects.toThrow(
      "Évaluation des pépites impossible",
    );
    expect(db.upserts).toEqual([]);
    expect(db.v12Args.has("a")).toBe(false);
  });

  it("stocke dans les détails le DPE, le coût énergétique, le marché local, la copropriété et les badges", () => {
    const evaluation = evaluatePepite(
      v12Input({
        energy: { dpeClass: "F", dpeSource: "ademe" },
        market: {
          propertyType: "Appartement",
          aggregate: {
            referenceYear: 2025,
            sales12Months: 55,
            medianRecentEurM2: 3_000,
            medianBaselineEurM2: 3_300,
            salesRecentYear: 50,
            salesBaselineYear: 45,
          },
        },
      }),
      "pepite-v1.3",
    );
    expect(evaluation.status).toBe("pepite");
    const badge = {
      key: "double_exit",
      label: "Double sortie",
      grossYieldPct: 9.1,
      monthlyRentEur: 900,
      totalCostEur: 118_800,
      rentSource: "anil_commune",
      rentReliability: "reliable",
    };
    const details = pepiteDetails(
      evaluation,
      facts({ coproDistress: [], badges: [badge] }) as never,
    ) as Row;

    expect(details).toMatchObject({
      dpeClass: "F",
      dpeSource: "ademe",
      energyRenovationEur: 15_000,
      habitableSurfaceM2: 60,
      totalCostEur: 96_000 + 15_000,
      coproDistress: [],
      market: {
        propertyType: "Appartement",
        aggregateAbsent: false,
        sales12Months: 55,
        trendEvaluated: true,
        declinePct: 9.09,
      },
      badges: [badge],
    });
  });

  it("un DPE inconnu est signalé par dpeClass nul dans les détails, sans coût ajouté", () => {
    const evaluation = evaluatePepite(
      v12Input({ energy: { dpeClass: null, dpeSource: null } }),
      "pepite-v1.3",
    );
    const details = pepiteDetails(evaluation, facts() as never) as Row;
    expect(details).toMatchObject({
      dpeClass: null,
      dpeSource: null,
      energyRenovationEur: null,
      totalCostEur: 96_000,
      badges: [],
      coproDistress: [],
    });
    expect(details.market).toMatchObject({ aggregateAbsent: true });
  });

  it("les détails d'une évaluation des versions antérieures n'ont ni DPE, ni marché, ni badge", () => {
    const details = pepiteDetails(favorableEvaluation(), facts() as never) as Row;
    expect(details).toMatchObject({
      dpeClass: null,
      dpeSource: null,
      energyRenovationEur: null,
      habitableSurfaceM2: null,
      market: null,
      coproDistress: [],
      badges: [],
    });
  });
});
