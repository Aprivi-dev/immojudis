import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: mocks.from,
    rpc: (name: string, args: Record<string, unknown>) =>
      name === "information_agent_case_recipients"
        ? readRecipients(args)
        : name === "preview_information_agent_reply_facts"
          ? readDisplayedFacts(args)
          : name in retainedIds
            ? readRetainedIds(name, args)
            : mocks.rpc(name, args),
  },
}));

import {
  AutoPublicationPassError,
  loadLatestAutoPublicationDecisions,
  runAutoPublicationPass,
  runAutoPublicationPassForCron,
} from "./auto-publication-store";

type Row = Record<string, unknown>;

/**
 * Faux client PostgREST en mémoire : il honore `eq`, `in`, `gte`, `order`, `range` et `limit`, plafonne
 * toute réponse à `maxRows` lignes comme `max-rows` (valeur inconnue en production : les tests la baissent),
 * et rend le total exact demandé par `count: "exact"`. Une table peut être forcée en erreur, éventuellement
 * pour les seules requêtes qui portent un filtre donné.
 */
let db: Record<string, Row[]>;
let failures: Record<string, { code: string; whenFilter?: string }>;
let queries: Array<{ table: string; filters: string[] }>;
let maxRows: number;
/** Règles lues en base : identifiants que chaque fonction retient parmi ceux demandés. */
const retainedIds: Record<string, string[]> = {
  information_agent_opposed_cases: [],
  sales_excluded_from_document_reading: [],
};

/** Type établi du destinataire (`information_agent_case_recipients`), porté par la ligne du dossier en mémoire. */
function readRecipients(args: Row) {
  const name = "information_agent_case_recipients";
  queries.push({ table: name, filters: [] });
  if (failures[name]) return Promise.resolve({ data: null, error: failures[name] });
  const data = db
    .information_agent_cases!.filter((row) => (args.p_case_ids as unknown[]).includes(row.id))
    .map((row) => ({
      case_id: row.id,
      recipient_type: row.recipient_type,
      announced: row.announced,
    }));
  return Promise.resolve({ data, error: null });
}

/** Faits que la fiche affiche encore : ceux que le test ne dit pas retirés (`hidden`). */
function readDisplayedFacts(args: Row) {
  const name = "preview_information_agent_reply_facts";
  queries.push({ table: name, filters: [] });
  if (failures[name]) return Promise.resolve({ data: null, error: failures[name] });
  const data = db
    .information_agent_fact_candidates!.filter(
      (row) => (args.p_fact_ids as unknown[]).includes(row.id) && !row.hidden,
    )
    .map((row) => ({ fact_id: row.id }));
  return Promise.resolve({ data, error: null });
}

function readRetainedIds(name: string, args: Row) {
  queries.push({ table: name, filters: [] });
  if (failures[name]) return Promise.resolve({ data: null, error: failures[name] });
  const asked = Object.values(args)[0] as string[];
  return Promise.resolve({
    data: asked.filter((id) => retainedIds[name]!.includes(id)),
    error: null,
  });
}

function query(table: string) {
  const filters: Array<(row: Row) => boolean> = [];
  const described: string[] = [];
  const orders: Array<[string, boolean]> = [];
  let from = 0;
  let to = Number.POSITIVE_INFINITY;
  let limit = Number.POSITIVE_INFINITY;
  let counted = false;
  const run = () => {
    queries.push({ table, filters: described });
    const failure = failures[table];
    if (failure && (!failure.whenFilter || described.includes(failure.whenFilter))) {
      return { data: null, error: { code: failure.code }, count: null };
    }
    let rows = (db[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
    const total = rows.length;
    rows = [...rows].sort((left, right) => {
      for (const [column, ascending] of orders) {
        const a = String(left[column] ?? "");
        const b = String(right[column] ?? "");
        if (a !== b) return (a < b ? -1 : 1) * (ascending ? 1 : -1);
      }
      return 0;
    });
    rows = rows.slice(from, Math.min(to + 1, rows.length));
    rows = rows.slice(0, Math.min(limit, maxRows));
    return { data: rows, error: null, count: counted ? total : null };
  };
  const chain: Record<string, unknown> = {
    select: (_columns: string, options?: { count?: string }) => {
      counted = options?.count === "exact";
      return chain;
    },
    eq: (column: string, value: unknown) => {
      described.push(`eq:${column}`);
      filters.push((row) => row[column] === value);
      return chain;
    },
    in: (column: string, values: unknown[]) => {
      described.push(`in:${column}`);
      filters.push((row) => values.includes(row[column]));
      return chain;
    },
    gte: (column: string, value: string) => {
      described.push(`gte:${column}`);
      filters.push((row) => String(row[column]) >= value);
      return chain;
    },
    order: (column: string, options?: { ascending?: boolean }) => {
      orders.push([column, options?.ascending ?? true]);
      return chain;
    },
    range: (start: number, end: number) => {
      from = start;
      to = end;
      return chain;
    },
    limit: (count: number) => {
      limit = count;
      return chain;
    },
    maybeSingle: () => {
      const result = run();
      return Promise.resolve({ data: result.data?.[0] ?? null, error: result.error });
    },
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
  };
  return chain;
}

const NOW = new Date("2026-11-20T12:00:00Z");
let sequence = 0;

function uuid(prefix: string) {
  sequence += 1;
  return `${prefix}-${String(sequence).padStart(6, "0")}`;
}

/** Verdict de Haiku « publier » pour un fait et sa valeur. */
function verdict(factId: string, value: number, patch: Row = {}) {
  db.information_agent_auto_publication_arbitrations!.push({
    id: uuid("arbitration"),
    fact_id: factId,
    status: "completed",
    publish: true,
    reason_code: "clear_statement",
    value,
    prompt_version: "auto_publication_arbiter_v3",
    recorded_at: "2026-11-19T11:00:00Z",
    ...patch,
  });
}

/** Un dossier « propre » : vente vide, dossier répondu, message authentifié, fait net, verdict « publier ». */
function seedCleanFact({
  factKey = "surface_m2",
  value = 54,
  createdAt = "2026-11-19T10:00:00Z",
}: { factKey?: string; value?: number; createdAt?: string } = {}) {
  const saleId = uuid("sale");
  const caseId = uuid("case");
  const messageId = uuid("message");
  const factId = uuid("fact");
  db.auction_sales!.push({
    id: saleId,
    property_type: "house",
    surface_m2: null,
    app_surface_m2: null,
    habitable_surface_m2: null,
    carrez_surface_m2: null,
    land_surface_m2: null,
    rooms_count: null,
    quality_flags: [],
    source_lot_selection: null,
  });
  db.information_agent_cases!.push({
    id: caseId,
    sent_at: "2026-11-18T09:00:00Z",
    recipient_type: "lawyer",
    announced: true,
    status: "replied",
    metadata: {},
  });
  db.information_agent_messages!.push({
    id: messageId,
    case_id: caseId,
    direction: "inbound",
    received_at: "2026-11-19T09:00:00Z",
    created_at: "2026-11-19T09:00:00Z",
    subject: "Re: demande",
    body_text: "La surface habitable est de 54 m².",
    metadata: {
      imported_manually: false,
      sender_matches_recipient: true,
      sender_authentication: { dkim: "pass", dmarc: "pass" },
      inbound_processing: { status: "completed" },
    },
  });
  db.information_agent_fact_candidates!.push({
    id: factId,
    case_id: caseId,
    message_id: messageId,
    sale_id: saleId,
    fact_key: factKey,
    status: "pending",
    evidence_asset_id: null,
    reviewed_by: null,
    proposed_value: { value },
    metadata: { semantic_agreement: true, semantic_extraction_method: "semantic_evidence_v3" },
    created_at: createdAt,
  });
  verdict(factId, value);
  return { saleId, caseId, messageId, factId };
}

function decision(row: Row) {
  db.information_agent_auto_publication_decisions!.push({
    id: uuid("decision"),
    policy_version: "auto_publication_v3",
    ...row,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  sequence = 0;
  queries = [];
  failures = {};
  maxRows = 1000;
  for (const name of Object.keys(retainedIds)) retainedIds[name] = [];
  db = {
    information_agent_auto_publication_settings: [{ singleton: true, mode: "simulation" }],
    information_agent_fact_candidates: [],
    information_agent_messages: [],
    information_agent_cases: [],
    auction_sales: [],
    information_agent_evidence_assets: [],
    information_agent_auto_publication_decisions: [],
    information_agent_auto_publication_arbitrations: [],
    information_agent_evidence_extractions: [],
  };
  mocks.from.mockImplementation(query);
  mocks.rpc.mockImplementation((name: string) =>
    Promise.resolve(
      name === "publish_information_agent_fact_auto"
        ? { data: { status: "published" }, error: null }
        : { data: true, error: null },
    ),
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

/** Décisions inscrites au journal (RPC de journal seulement). */
function recorded() {
  return mocks.rpc.mock.calls
    .filter(([name]) => name === "record_information_agent_auto_publication_decision")
    .map(([, args]) => args as Record<string, unknown>);
}

/** Appels de la RPC de publication automatique. */
function published() {
  return mocks.rpc.mock.calls
    .filter(([name]) => name === "publish_information_agent_fact_auto")
    .map(([, args]) => args as Record<string, unknown>);
}

describe("passe de simulation : modes", () => {
  it("mode arrêt : rien n'est lu ni calculé", async () => {
    db.information_agent_auto_publication_settings = [{ singleton: true, mode: "off" }];
    expect(await runAutoPublicationPass({ now: NOW })).toEqual({
      status: "inactive",
      mode: "off",
    });
    expect(queries.map((item) => item.table)).toEqual([
      "information_agent_auto_publication_settings",
    ]);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("table absente : un échec comme un autre, avec son seul code (plus de tolérance de migration)", async () => {
    failures.information_agent_auto_publication_settings = { code: "PGRST205" };
    await expect(runAutoPublicationPass({ now: NOW })).rejects.toMatchObject({
      code: "PGRST205",
    });
    expect(await runAutoPublicationPassForCron()).toEqual({
      status: "failed",
      code: "PGRST205",
    });
  });

  it("toute autre erreur du réglage est un échec, avec son seul code", async () => {
    failures.information_agent_auto_publication_settings = { code: "PGRST301" };
    await expect(runAutoPublicationPass({ now: NOW })).rejects.toMatchObject({
      code: "PGRST301",
    });
    expect(await runAutoPublicationPassForCron()).toEqual({
      status: "failed",
      code: "PGRST301",
    });
  });

  it("un code qui n'est pas un mot n'est ni rendu ni journalisé", async () => {
    const personal = "client@example.test";
    failures.information_agent_auto_publication_settings = { code: personal };
    expect(await runAutoPublicationPassForCron()).toEqual({ status: "failed", code: "unknown" });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(personal);
  });

  it("un réglage illisible lève une erreur", async () => {
    db.information_agent_auto_publication_settings = [];
    await expect(runAutoPublicationPass({ now: NOW })).rejects.toThrow(/missing or unreadable/);
  });
});

describe("passe de simulation : lecture filtrée", () => {
  it("ne lit que les faits en attente des champs de la liste fermée, et inscrit la décision", async () => {
    const { factId } = seedCleanFact();
    const other = seedCleanFact();
    db.information_agent_fact_candidates!.find((row) => row.id === other.factId)!.status =
      "conflict";
    // Hors de la liste fermée (la date de vente ; l'occupation et la mise à prix y sont depuis le 29/11/2026).
    const occupancy = seedCleanFact({ factKey: "sale_date" });
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ status: "done", examined: 1, recorded: 1, wouldPublish: 1 });
    expect(recorded()).toEqual([
      {
        p_fact_id: factId,
        p_fact_key: "surface_m2",
        p_outcome: "would_publish",
        p_reasons: [],
        p_policy_version: "auto_publication_v3",
      },
    ]);
    expect(recorded().some((args) => args.p_fact_id === occupancy.factId)).toBe(false);
  });

  it("pagine au-delà de 100 faits", async () => {
    for (let index = 0; index < 150; index += 1) {
      seedCleanFact({ createdAt: `2026-11-19T10:${String(index % 60).padStart(2, "0")}:00Z` });
    }
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ status: "done", examined: 150, truncated: false });
    expect(mocks.rpc).toHaveBeenCalledTimes(150);
  });

  it("une décision identique à la dernière du journal n'est pas réécrite", async () => {
    const { factId, caseId, saleId } = seedCleanFact();
    decision({
      fact_id: factId,
      case_id: caseId,
      sale_id: saleId,
      fact_key: "surface_m2",
      outcome: "would_publish",
      reasons: [],
      decided_at: "2026-11-20T08:00:00Z",
    });
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ unchanged: 1, recorded: 0 });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("une lecture dont le total dépasse les lignes reçues est tronquée : relecture, signalée", async () => {
    maxRows = 300;
    const { saleId, messageId } = seedCleanFact();
    for (let index = 0; index < 300; index += 1) {
      db.information_agent_fact_candidates!.push({
        id: `noise-${String(index).padStart(5, "0")}`,
        case_id: "case-noise",
        message_id: messageId === "x" ? "y" : `noise-message-${index}`,
        sale_id: saleId,
        fact_key: "rooms_count",
        status: "rejected",
        proposed_value: { value: 3 },
        created_at: "2026-01-01T00:00:00Z",
      });
    }
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ wouldPublish: 0, unreadable: 1 });
    expect(recorded()[0]).toMatchObject({
      p_outcome: "review",
      p_reasons: expect.arrayContaining(["input_unreadable"]),
    });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("truncated"));
  });

  it("une valeur contradictoire dans un second message du dossier renvoie en relecture", async () => {
    const { saleId, caseId, factId } = seedCleanFact();
    db.information_agent_messages!.push({
      id: "message-erratum",
      case_id: caseId,
      direction: "inbound",
      received_at: "2026-11-19T11:00:00Z",
      created_at: "2026-11-19T11:00:00Z",
      subject: "Erratum",
      body_text: "Erratum : 48 m².",
      metadata: { inbound_processing: { status: "completed" } },
    });
    db.information_agent_fact_candidates!.push({
      id: "fact-erratum",
      case_id: caseId,
      message_id: "message-erratum",
      sale_id: saleId,
      fact_key: "surface_m2",
      status: "pending",
      evidence_asset_id: null,
      reviewed_by: null,
      proposed_value: { value: 48 },
      metadata: {},
      created_at: "2026-11-19T11:00:00Z",
    });
    await runAutoPublicationPass({ now: NOW });
    expect(recorded().find((args) => args.p_fact_id === factId)).toMatchObject({
      p_outcome: "review",
      p_reasons: expect.arrayContaining(["other_value_for_sale"]),
    });
  });

  it("le corps lu par l'IA seule porte son propre motif, pas « pièce jointe »", async () => {
    const { factId } = seedCleanFact();
    db.information_agent_fact_candidates!.find((row) => row.id === factId)!.evidence_asset_id =
      "asset-body";
    db.information_agent_evidence_assets!.push({
      id: "asset-body",
      metadata: { evidence_kind: "email_body" },
    });
    await runAutoPublicationPass({ now: NOW });
    const reasons = recorded()[0]!.p_reasons as string[];
    expect(reasons).toContain("semantic_only_body");
    expect(reasons).not.toContain("attachment_source");
  });

  it("une lecture de contexte en échec donne « relecture » et est signalée", async () => {
    seedCleanFact();
    failures.auction_sales = { code: "57014" };
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ status: "done", wouldPublish: 0, review: 1, unreadable: 1 });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("57014"));
  });
});

describe("passe de simulation : plafonds", () => {
  it("un fait « publié » un jour antérieur sort du lot : il ne pèse pas sur le plafond du jour", async () => {
    for (let index = 0; index < 10; index += 1) {
      const old = seedCleanFact();
      decision({
        fact_id: old.factId,
        case_id: old.caseId,
        sale_id: old.saleId,
        fact_key: "surface_m2",
        outcome: "would_publish",
        reasons: [],
        decided_at: "2026-11-19T15:00:00Z",
      });
    }
    seedCleanFact();
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ examined: 11, frozen: 10, wouldPublish: 1, recorded: 1 });
  });

  it("le champ d'un fait « publié » un jour antérieur reste rempli, et son dossier compte", async () => {
    const first = seedCleanFact();
    decision({
      fact_id: first.factId,
      case_id: first.caseId,
      sale_id: first.saleId,
      fact_key: "surface_m2",
      outcome: "would_publish",
      reasons: [],
      decided_at: "2026-11-18T15:00:00Z",
    });
    // Second fait, même vente et même champ, dans un autre message du même dossier.
    db.information_agent_messages!.push({
      id: "message-2",
      case_id: first.caseId,
      direction: "inbound",
      received_at: "2026-11-19T08:00:00Z",
      created_at: "2026-11-19T08:00:00Z",
      subject: "Re",
      body_text: "54 m².",
      metadata: {
        imported_manually: false,
        sender_matches_recipient: true,
        sender_authentication: { dkim: "pass", dmarc: "pass" },
        inbound_processing: { status: "completed" },
      },
    });
    db.information_agent_fact_candidates!.push({
      id: "fact-2",
      case_id: first.caseId,
      message_id: "message-2",
      sale_id: first.saleId,
      fact_key: "surface_m2",
      status: "pending",
      evidence_asset_id: null,
      reviewed_by: null,
      proposed_value: { value: 54 },
      metadata: { semantic_agreement: true, semantic_extraction_method: "semantic_evidence_v3" },
      created_at: "2026-11-19T08:00:00Z",
    });
    verdict("fact-2", 54);
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ frozen: 1 });
    expect(recorded().find((args) => args.p_fact_id === "fact-2")).toMatchObject({
      p_outcome: "review",
      p_reasons: expect.arrayContaining(["field_already_filled_in_simulation"]),
    });
  });

  it("le plafond du jour compte les faits « publiés » aujourd'hui hors du lot", async () => {
    for (let index = 0; index < 10; index += 1) {
      decision({
        fact_id: `published-${index}`,
        case_id: `case-x-${index}`,
        sale_id: `sale-x-${index}`,
        fact_key: "surface_m2",
        outcome: "would_publish",
        reasons: [],
        decided_at: "2026-11-20T08:00:00Z",
      });
    }
    seedCleanFact();
    await runAutoPublicationPass({ now: NOW });
    expect(recorded()[0]).toMatchObject({ p_outcome: "review", p_reasons: ["daily_cap_reached"] });
  });
});

describe("passe de simulation : écriture bornée", () => {
  it("s'arrête après trois échecs consécutifs du même code", async () => {
    for (let index = 0; index < 5; index += 1) seedCleanFact();
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "23514" } });
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ recordFailed: 3, stoppedOnRepeatedError: true });
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
  });

  it("le budget de temps est vérifié avant de calculer la moindre décision", async () => {
    for (let index = 0; index < 3; index += 1) seedCleanFact();
    let ticks = 0;
    const result = await runAutoPublicationPass({
      now: NOW,
      timeBudgetMs: 10,
      // Départ à 0, puis le budget est déjà épuisé quand la première décision serait calculée.
      clock: () => (ticks++ < 1 ? 0 : 1_000),
    });
    expect(result).toMatchObject({
      status: "time_limit_reached",
      examined: 3,
      wouldPublish: 0,
      review: 0,
      unchanged: 0,
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("s'arrête quand le temps de la passe est épuisé, avec un statut explicite", async () => {
    for (let index = 0; index < 3; index += 1) seedCleanFact();
    let ticks = 0;
    const result = await runAutoPublicationPass({
      now: NOW,
      timeBudgetMs: 10,
      clock: () => (ticks++ < 2 ? 0 : 1_000),
    });
    expect(result).toMatchObject({ status: "time_limit_reached", timedOut: true });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});

describe("dernières décisions pour l'affichage", () => {
  it("rend la plus récente de chaque fait", async () => {
    decision({
      fact_id: "fact-a",
      outcome: "review",
      reasons: ["field_not_empty"],
      decided_at: "2026-11-19T08:00:00Z",
    });
    decision({
      fact_id: "fact-a",
      outcome: "would_publish",
      reasons: [],
      decided_at: "2026-11-20T08:00:00Z",
    });
    const latest = await loadLatestAutoPublicationDecisions(["fact-a", "fact-b"]);
    expect(latest.get("fact-a")).toMatchObject({ outcome: "would_publish" });
    expect(latest.has("fact-b")).toBe(false);
  });

  it("une lecture tronquée est une erreur, jamais « pas encore calculée »", async () => {
    maxRows = 300;
    for (let index = 0; index < 301; index += 1) {
      decision({
        fact_id: "fact-a",
        outcome: "review",
        reasons: ["field_not_empty"],
        decided_at: `2026-11-19T08:00:00.${String(index).padStart(3, "0")}Z`,
      });
    }
    await expect(loadLatestAutoPublicationDecisions(["fact-a", "fact-b"])).rejects.toThrow(
      /truncated/,
    );
  });
});

describe("passe de simulation : état global illisible", () => {
  it("dernières décisions illisibles : échec sans rien écrire (le gel n'est pas défait)", async () => {
    const old = seedCleanFact();
    decision({
      fact_id: old.factId,
      case_id: old.caseId,
      sale_id: old.saleId,
      fact_key: "surface_m2",
      outcome: "would_publish",
      reasons: [],
      decided_at: "2026-11-19T15:00:00Z",
    });
    failures.information_agent_auto_publication_decisions = {
      code: "57014",
      whenFilter: "in:fact_id",
    };
    await expect(runAutoPublicationPass({ now: NOW })).rejects.toBeInstanceOf(
      AutoPublicationPassError,
    );
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(await runAutoPublicationPassForCron()).toEqual({
      status: "failed",
      code: "decisions_unreadable",
    });
  });

  it("dernières décisions tronquées : échec sans rien écrire", async () => {
    maxRows = 300;
    const { factId, caseId, saleId } = seedCleanFact();
    for (let index = 0; index < 301; index += 1) {
      decision({
        fact_id: factId,
        case_id: caseId,
        sale_id: saleId,
        fact_key: "surface_m2",
        outcome: "review",
        reasons: ["field_not_empty"],
        decided_at: `2026-11-19T08:00:00.${String(index).padStart(3, "0")}Z`,
      });
    }
    await expect(runAutoPublicationPass({ now: NOW })).rejects.toMatchObject({
      code: "decisions_unreadable",
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("compteurs illisibles : échec sans rien écrire", async () => {
    seedCleanFact();
    failures.information_agent_auto_publication_decisions = {
      code: "57014",
      whenFilter: "eq:outcome",
    };
    await expect(runAutoPublicationPass({ now: NOW })).rejects.toMatchObject({
      code: "counters_unreadable",
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("passe de simulation : branchements prouvés", () => {
  it("le compteur par dossier compte les faits figés : un troisième fait sort en plafond du dossier", async () => {
    const first = seedCleanFact({ factKey: "surface_m2", value: 90 });
    for (const [factKey, id] of [
      ["surface_m2", first.factId],
      ["land_surface_m2", "fact-land"],
    ] as const) {
      if (factKey === "land_surface_m2") {
        db.information_agent_fact_candidates!.push({
          ...db.information_agent_fact_candidates!.find((row) => row.id === first.factId)!,
          id,
          fact_key: factKey,
          proposed_value: { value: 600 },
          created_at: "2026-11-19T10:01:00Z",
        });
      }
      decision({
        fact_id: id,
        case_id: first.caseId,
        sale_id: first.saleId,
        fact_key: factKey,
        outcome: "would_publish",
        reasons: [],
        decided_at: "2026-11-18T15:00:00Z",
      });
    }
    db.information_agent_fact_candidates!.push({
      ...db.information_agent_fact_candidates!.find((row) => row.id === first.factId)!,
      id: "fact-rooms",
      fact_key: "rooms_count",
      proposed_value: { value: 4 },
      created_at: "2026-11-19T10:02:00Z",
    });
    verdict("fact-rooms", 4);
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ frozen: 2 });
    expect(recorded()).toEqual([
      expect.objectContaining({
        p_fact_id: "fact-rooms",
        p_outcome: "review",
        p_reasons: ["case_cap_reached"],
      }),
    ]);
  });

  it("les messages postérieurs du dossier sont transmis au moteur", async () => {
    const { caseId, factId } = seedCleanFact();
    db.information_agent_messages!.push({
      id: "message-later",
      case_id: caseId,
      direction: "inbound",
      received_at: "2026-11-19T12:00:00Z",
      created_at: "2026-11-19T12:00:00Z",
      subject: "Re: demande",
      body_text: "Finalement, ne publiez pas cette surface.",
      metadata: { inbound_processing: { status: "completed" } },
    });
    await runAutoPublicationPass({ now: NOW });
    expect(recorded().find((args) => args.p_fact_id === factId)).toMatchObject({
      p_outcome: "review",
      p_reasons: expect.arrayContaining(["later_message_in_case"]),
    });
  });

  it("un message reçu à la même seconde, écrit après, compte comme postérieur", async () => {
    const { caseId, factId } = seedCleanFact();
    db.information_agent_messages!.push({
      id: "message-same-second",
      case_id: caseId,
      direction: "inbound",
      received_at: "2026-11-19T09:00:00Z",
      created_at: "2026-11-19T09:00:01Z",
      subject: "Re: demande",
      body_text: "Ne publiez pas, merci.",
      metadata: { inbound_processing: { status: "completed" } },
    });
    await runAutoPublicationPass({ now: NOW });
    expect(recorded().find((args) => args.p_fact_id === factId)).toMatchObject({
      p_reasons: expect.arrayContaining(["later_message_in_case"]),
    });
  });

  it("les faits voisins ne sont lus que pour les champs de la liste fermée", async () => {
    seedCleanFact();
    await runAutoPublicationPass({ now: NOW });
    const related = queries.filter(
      (item) =>
        item.table === "information_agent_fact_candidates" && item.filters.includes("in:sale_id"),
    );
    expect(related.length).toBeGreaterThan(0);
    for (const item of related) expect(item.filters).toContain("in:fact_key");
    const open = queries.filter(
      (item) =>
        item.table === "information_agent_fact_candidates" && item.filters.includes("eq:status"),
    );
    for (const item of open) expect(item.filters).toContain("in:fact_key");
  });

  it("une pagination plus courte que demandé (plafond serveur bas) ne fait sauter aucun fait", async () => {
    maxRows = 30;
    for (let index = 0; index < 70; index += 1) {
      seedCleanFact({ createdAt: `2026-11-19T10:${String(index % 60).padStart(2, "0")}:00Z` });
    }
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ examined: 70, truncated: false });
  });
});

describe("passe du moteur v2 : verdict de Haiku et contrôles structurels", () => {
  it("sans verdict de Haiku : relecture « verdict pas encore rendu »", async () => {
    const { factId } = seedCleanFact();
    db.information_agent_auto_publication_arbitrations = [];
    await runAutoPublicationPass({ now: NOW });
    expect(recorded().find((args) => args.p_fact_id === factId)).toMatchObject({
      p_outcome: "review",
      p_reasons: ["arbiter_pending"],
    });
  });

  it("le dernier verdict compte : un refus après un accord renvoie en relecture", async () => {
    const { factId } = seedCleanFact();
    verdict(factId, 54, {
      publish: false,
      reason_code: "conditional_or_approximate",
      recorded_at: "2026-11-19T12:00:00Z",
    });
    await runAutoPublicationPass({ now: NOW });
    expect(recorded()[0]).toMatchObject({ p_outcome: "review", p_reasons: ["arbiter_declined"] });
  });

  it("le motif générique de la réception ne bloque pas ; un contact opposé bloque", async () => {
    const clean = seedCleanFact();
    db.information_agent_messages!.find((row) => row.id === clean.messageId)!.metadata = {
      imported_manually: false,
      sender_matches_recipient: true,
      sender_authentication: { dkim: "pass", dmarc: "pass" },
      inbound_processing: { status: "review", reason: "candidate_or_attachment_review" },
    };
    const opposed = seedCleanFact();
    retainedIds.information_agent_opposed_cases = [opposed.caseId];
    await runAutoPublicationPass({ now: NOW });
    expect(recorded().find((args) => args.p_fact_id === clean.factId)).toMatchObject({
      p_outcome: "would_publish",
    });
    expect(recorded().find((args) => args.p_fact_id === opposed.factId)).toMatchObject({
      p_outcome: "review",
      p_reasons: ["contact_opposed"],
    });
  });

  it("verdicts illisibles : relecture, motif « données illisibles »", async () => {
    seedCleanFact();
    failures.information_agent_auto_publication_arbitrations = { code: "57014" };
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ unreadable: 1, wouldPublish: 0 });
  });
});

describe("passe du moteur v2 : analyses du message", () => {
  function analysis(
    messageId: string,
    status: string,
    attempts: number,
    patch: Record<string, unknown> = {},
  ) {
    db.information_agent_evidence_extractions!.push({
      id: uuid("extraction"),
      case_id: db.information_agent_messages!.find((row) => row.id === messageId)!.case_id,
      message_id: messageId,
      status,
      attempts,
      locked_at: null,
      complete: status === "completed" ? true : null,
      ...patch,
    });
  }

  it.each([
    ["en file", "queued", 0],
    ["en cours", "processing", 1],
    ["en échec avec des essais restants", "failed", 2],
  ])(
    "une analyse %s du message : relecture « analyse en cours »",
    async (_label, status, attempts) => {
      const { factId, messageId } = seedCleanFact();
      analysis(messageId, status, attempts);
      await runAutoPublicationPass({ now: NOW });
      expect(recorded()).toEqual([
        expect.objectContaining({
          p_fact_id: factId,
          p_outcome: "review",
          p_reasons: ["evidence_pending"],
        }),
      ]);
    },
  );

  it("en mode automatique, une analyse en file n'appelle pas la RPC de publication", async () => {
    db.information_agent_auto_publication_settings = [{ singleton: true, mode: "auto" }];
    const { messageId } = seedCleanFact();
    analysis(messageId, "queued", 0);
    await runAutoPublicationPass({ now: NOW });
    expect(published()).toEqual([]);
    expect(recorded()).toEqual([
      expect.objectContaining({ p_outcome: "review", p_reasons: ["evidence_pending"] }),
    ]);
  });

  it("des analyses finies et lues en entier ne retiennent pas la publication", async () => {
    const { messageId } = seedCleanFact();
    analysis(messageId, "completed", 1);
    analysis(messageId, "completed", 2);
    await runAutoPublicationPass({ now: NOW });
    expect(recorded()).toEqual([expect.objectContaining({ p_outcome: "would_publish" })]);
  });

  it.each([
    ["en échec définitif (3 essais)", "failed", 3, {}],
    ["protégée par un mot de passe", "needs_password", 1, {}],
    ["non prise en charge", "unsupported", 1, {}],
    ["bloquée en cours, essais épuisés", "processing", 3, { locked_at: "2026-11-20T09:00:00Z" }],
    ["terminée, lecture partielle", "completed", 1, { complete: false }],
  ])(
    "une pièce %s : relecture « pièce illisible », jamais publiée",
    async (_label, status, attempts, patch) => {
      db.information_agent_auto_publication_settings = [{ singleton: true, mode: "auto" }];
      const { messageId } = seedCleanFact();
      analysis(messageId, status, attempts, patch);
      await runAutoPublicationPass({ now: NOW });
      expect(published()).toEqual([]);
      expect(recorded()).toEqual([
        expect.objectContaining({ p_outcome: "review", p_reasons: ["attachment_unreadable"] }),
      ]);
    },
  );

  it("une pièce refusée à la réception : relecture « pièce illisible », jamais publiée", async () => {
    db.information_agent_auto_publication_settings = [{ singleton: true, mode: "auto" }];
    const { messageId } = seedCleanFact();
    const message = db.information_agent_messages!.find((row) => row.id === messageId)!;
    message.metadata = { ...(message.metadata as object), rejected_attachment_count: 1 };
    await runAutoPublicationPass({ now: NOW });
    expect(published()).toEqual([]);
    expect(recorded()).toEqual([
      expect.objectContaining({ p_outcome: "review", p_reasons: ["attachment_unreadable"] }),
    ]);
  });

  it("un dépôt lu sur le lien du dossier n'arrête pas la réponse ; ses pièces à lire, si", async () => {
    const { messageId } = seedCleanFact();
    const message = db.information_agent_messages!.find((row) => row.id === messageId)!;
    db.information_agent_messages!.push({
      ...message,
      id: "deposit",
      body_text: "Voici le dossier.",
      metadata: { channel: "portal" },
    });
    await runAutoPublicationPass({ now: NOW });
    expect(recorded()).toEqual([expect.objectContaining({ p_outcome: "would_publish" })]);

    mocks.rpc.mockClear();
    analysis("deposit", "queued", 0);
    await runAutoPublicationPass({ now: NOW });
    expect(recorded()).toEqual([
      expect.objectContaining({ p_outcome: "review", p_reasons: ["evidence_pending"] }),
    ]);
  });

  it("analyses illisibles : relecture, motif « données illisibles »", async () => {
    seedCleanFact();
    failures.information_agent_evidence_extractions = { code: "PGRST301" };
    await runAutoPublicationPass({ now: NOW });
    expect(recorded()).toEqual([
      expect.objectContaining({ p_reasons: expect.arrayContaining(["input_unreadable"]) }),
    ]);
  });
});

describe("passe du moteur v2 : mode automatique", () => {
  beforeEach(() => {
    db.information_agent_auto_publication_settings = [{ singleton: true, mode: "auto" }];
  });

  it("« publier » appelle la seule RPC de publication, avec la version de la règle, sans écrire au journal", async () => {
    const { factId } = seedCleanFact();
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ status: "done", mode: "auto", published: 1, recorded: 0 });
    expect(published()).toEqual([
      {
        p_fact_id: factId,
        p_fact_key: "surface_m2",
        p_policy_version: "auto_publication_v3",
        p_arbiter_version: "auto_publication_arbiter_v3",
      },
    ]);
    expect(recorded()).toEqual([]);
  });

  it("une relecture s'inscrit au journal, sans appel de la RPC de publication", async () => {
    const { factId } = seedCleanFact();
    db.information_agent_auto_publication_arbitrations = [];
    await runAutoPublicationPass({ now: NOW });
    expect(published()).toEqual([]);
    expect(recorded()).toEqual([
      expect.objectContaining({ p_fact_id: factId, p_outcome: "review" }),
    ]);
  });

  it("arrêt d'urgence pendant la passe : la RPC rend « inactive », plus rien n'est tenté", async () => {
    seedCleanFact();
    seedCleanFact();
    mocks.rpc.mockResolvedValue({ data: { status: "inactive" }, error: null });
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ status: "stopped", published: 0 });
    expect(published()).toHaveLength(1);
  });

  it("vente occupée par un import : publication remise à la passe suivante, rien n'est écrit", async () => {
    seedCleanFact();
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "55P03" } });
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ deferred: 1, publishFailed: 0 });
    expect(recorded()).toEqual([]);
  });

  it("publication en échec : relecture humaine (« publication_failed »), jamais retentée", async () => {
    const { factId, caseId, saleId } = seedCleanFact();
    mocks.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === "publish_information_agent_fact_auto"
          ? { data: null, error: { code: "P0001" } }
          : { data: true, error: null },
      ),
    );
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ publishFailed: 1 });
    expect(recorded()).toEqual([
      expect.objectContaining({ p_fact_id: factId, p_reasons: ["publication_failed"] }),
    ]);

    mocks.rpc.mockClear();
    decision({
      fact_id: factId,
      case_id: caseId,
      sale_id: saleId,
      fact_key: "surface_m2",
      outcome: "review",
      reasons: ["publication_failed"],
      decided_at: "2026-11-20T11:00:00Z",
    });
    const again = await runAutoPublicationPass({ now: NOW });
    expect(again).toMatchObject({ frozen: 1 });
    expect(published()).toEqual([]);
  });

  it("fait déjà publié (réponse précédente perdue) : rien n'est écrit, rien n'est compté comme publié", async () => {
    seedCleanFact();
    mocks.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === "publish_information_agent_fact_auto"
          ? { data: { status: "already_published" }, error: null }
          : { data: true, error: null },
      ),
    );
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ published: 0, publishFailed: 0, unchanged: 1 });
    expect(recorded()).toEqual([]);
  });

  it.each([
    ["sans code (réseau)", { message: "fetch failed", code: "" }],
    ["sans champ code", { message: "fetch failed" }],
    ["sans code, mais avec un nom", { name: "PostgrestError", message: "fetch failed", code: "" }],
  ])(
    "erreur passagère %s : remise à la passe suivante, jamais « publication_failed »",
    async (_label, error) => {
      seedCleanFact();
      mocks.rpc.mockImplementation((name: string) =>
        Promise.resolve(
          name === "publish_information_agent_fact_auto"
            ? { data: null, error }
            : { data: true, error: null },
        ),
      );
      const result = await runAutoPublicationPass({ now: NOW });
      expect(result).toMatchObject({ deferred: 1, publishFailed: 0 });
      expect(recorded()).toEqual([
        expect.objectContaining({ p_outcome: "review", p_reasons: ["publication_deferred"] }),
      ]);
    },
  );

  it("report sans code : tracé au journal, puis relecture humaine et cron en échec au-delà d'une heure", async () => {
    const { factId, caseId, saleId } = seedCleanFact();
    mocks.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === "publish_information_agent_fact_auto"
          ? { data: null, error: { message: "fetch failed", code: "" } }
          : { data: true, error: null },
      ),
    );
    const first = await runAutoPublicationPass({ now: NOW });
    expect(first).toMatchObject({ deferred: 1, publishFailed: 0 });
    expect(recorded()).toEqual([
      expect.objectContaining({ p_fact_id: factId, p_reasons: ["publication_deferred"] }),
    ]);

    // Report tracé il y a 20 minutes : encore reporté, rien de plus n'est écrit.
    const trace = {
      fact_id: factId,
      case_id: caseId,
      sale_id: saleId,
      fact_key: "surface_m2",
      outcome: "review",
      reasons: ["publication_deferred"],
    };
    decision({ ...trace, decided_at: "2026-11-20T11:40:00Z" });
    mocks.rpc.mockClear();
    expect(await runAutoPublicationPass({ now: NOW })).toMatchObject({
      deferred: 1,
      publishFailed: 0,
    });
    expect(recorded()).toEqual([]);

    // Report tracé il y a plus d'une heure : relecture humaine, et le cron échouera (publishFailed).
    db.information_agent_auto_publication_decisions = [];
    decision({ ...trace, decided_at: "2026-11-20T10:30:00Z" });
    mocks.rpc.mockClear();
    expect(await runAutoPublicationPass({ now: NOW })).toMatchObject({
      deferred: 0,
      publishFailed: 1,
    });
    expect(recorded()).toEqual([
      expect.objectContaining({ p_fact_id: factId, p_reasons: ["publication_failed"] }),
    ]);
  });

  it("une réponse inattendue de la RPC est un échec de publication, pas une publication", async () => {
    seedCleanFact();
    mocks.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === "publish_information_agent_fact_auto"
          ? { data: { status: "ok" }, error: null }
          : { data: true, error: null },
      ),
    );
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ published: 0, publishFailed: 1 });
  });

  it("les plafonds se comptent sur les publications faites, pas sur la simulation", async () => {
    for (let index = 0; index < 10; index += 1) {
      decision({
        fact_id: `simulated-${index}`,
        case_id: `case-s-${index}`,
        sale_id: `sale-s-${index}`,
        fact_key: "surface_m2",
        outcome: "would_publish",
        reasons: [],
        decided_at: "2026-11-20T08:00:00Z",
      });
    }
    seedCleanFact();
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ published: 1 });
  });
});

describe("faits d'une pièce jointe, mise à prix et occupation (décision du 29/11/2026)", () => {
  /** Le fait propre devient un fait lu par l'IA dans un cahier joint, lu en entier, page 3. */
  function attachToPiece(
    factId: string,
    messageId: string,
    extraction: Row = {},
    fact: Row = {},
    asset: Row = {},
  ): string {
    const assetId = uuid("asset");
    db.information_agent_evidence_assets!.push({
      id: assetId,
      message_id: messageId,
      metadata: { content_trust: "untrusted_external_evidence" },
      provider_attachment_id: "att-1",
      ...asset,
    });
    db.information_agent_evidence_extractions!.push({
      id: uuid("extraction"),
      asset_id: assetId,
      case_id: db.information_agent_messages!.find((row) => row.id === messageId)!.case_id,
      message_id: messageId,
      status: "completed",
      attempts: 1,
      locked_at: null,
      complete: true,
      document_kind: "cahier_conditions_vente",
      reading: {
        complete: true,
        model_pages: [1, 2, 3],
        prompt_injection_seen: false,
        first_annex_page: null,
        pv_or_lease_pages: [],
        named_occupant_pages: [],
      },
      extracted_facts: [{ fact_key: "surface_m2", proposed_value: { value: 54 } }],
      ...extraction,
    });
    Object.assign(db.information_agent_fact_candidates!.find((row) => row.id === factId)!, {
      evidence_asset_id: assetId,
      extraction_method: "semantic_evidence_v3",
      source_page: 3,
      evidence_excerpt: "La surface habitable du bien vendu est de 54 m²",
      ...fact,
    });
    return assetId;
  }

  it("un fait d'une pièce lue en entier par l'IA, citation retrouvée, aurait été publié", async () => {
    const { factId, messageId } = seedCleanFact();
    attachToPiece(factId, messageId);
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ status: "done", wouldPublish: 1, unreadable: 0 });
    expect(recorded()).toEqual([
      expect.objectContaining({ p_fact_id: factId, p_outcome: "would_publish" }),
    ]);
    expect(
      queries.some(
        (item) =>
          item.table === "information_agent_evidence_extractions" &&
          item.filters.includes("in:asset_id"),
      ),
    ).toBe(true);
  });

  it("vente exclue de la lecture des pièces : relecture d'un fait de pièce, pas d'un fait du corps", async () => {
    const piece = seedCleanFact();
    attachToPiece(piece.factId, piece.messageId);
    const body = seedCleanFact();
    retainedIds.sales_excluded_from_document_reading = [piece.saleId, body.saleId];
    await runAutoPublicationPass({ now: NOW });
    expect(recorded().find((args) => args.p_fact_id === piece.factId)).toMatchObject({
      p_outcome: "review",
      p_reasons: ["attachment_reading_excluded"],
    });
    expect(recorded().find((args) => args.p_fact_id === body.factId)).toMatchObject({
      p_outcome: "would_publish",
    });
  });

  it.each(["information_agent_opposed_cases", "sales_excluded_from_document_reading"])(
    "règle illisible (%s) : relecture, jamais publié",
    async (name) => {
      const { factId, messageId } = seedCleanFact();
      attachToPiece(factId, messageId);
      failures[name] = { code: "57014" };
      const result = await runAutoPublicationPass({ now: NOW });
      expect(result).toMatchObject({ unreadable: 1, wouldPublish: 0 });
      expect(recorded()[0]).toMatchObject({ p_reasons: ["input_unreadable"] });
    },
  );

  it.each<[string, Row, Row, string]>([
    [
      "page source non lue par l'IA",
      { reading: { complete: true, model_pages: [1], prompt_injection_seen: false } },
      {},
      "attachment_unreadable",
    ],
    [
      "fait des seules règles",
      {},
      { extraction_method: "document_ocr_v1" },
      "semantic_not_confirmed",
    ],
    ["bail", { document_kind: "bail" }, {}, "attachment_kind_excluded"],
    [
      "valeur contraire des règles, gardée hors des faits",
      { rule_signals: [{ fact_key: "surface_m2", proposed_value: { value: 61 } }] },
      {},
      "other_value_in_reply",
    ],
    [
      "autre valeur dans la pièce",
      {
        extracted_facts: [
          { fact_key: "surface_m2", proposed_value: { value: 54 } },
          { fact_key: "surface_m2", proposed_value: { value: 61 } },
        ],
      },
      {},
      "other_value_in_reply",
    ],
  ])("%s : relecture", async (_label, extraction, fact, reason) => {
    const { factId, messageId } = seedCleanFact();
    attachToPiece(factId, messageId, extraction, fact);
    await runAutoPublicationPass({ now: NOW });
    const [args] = recorded();
    expect(args).toMatchObject({ p_fact_id: factId, p_outcome: "review" });
    expect(args!.p_reasons).toContain(reason);
  });

  it("une pièce d'un autre message que le fait : relecture, données illisibles (même règle que la base)", async () => {
    const { factId, messageId } = seedCleanFact();
    attachToPiece(factId, messageId, {}, {}, { message_id: uuid("message") });
    await runAutoPublicationPass({ now: NOW });
    const [args] = recorded();
    expect(args).toMatchObject({ p_fact_id: factId, p_outcome: "review" });
    expect(args!.p_reasons).toContain("input_unreadable");
  });

  it("une analyse de la pièce absente : la pièce n'est pas lue, jamais une lecture illisible", async () => {
    const { factId, messageId } = seedCleanFact();
    attachToPiece(factId, messageId);
    db.information_agent_evidence_extractions = [];
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ unreadable: 0 });
    expect(recorded()[0]!.p_reasons).toContain("attachment_unreadable");
  });

  it("une lecture des analyses de pièces en échec : relecture, motif « illisible »", async () => {
    const { factId, messageId } = seedCleanFact();
    attachToPiece(factId, messageId);
    failures.information_agent_evidence_extractions = { code: "57014", whenFilter: "in:asset_id" };
    const result = await runAutoPublicationPass({ now: NOW });
    expect(result).toMatchObject({ unreadable: 1 });
    expect(recorded()[0]!.p_reasons).toContain("input_unreadable");
  });

  it("un fait de la même pièce lu sur une page exclue ne bloque plus ; sur une page admissible ou d'une autre pièce, si (30/11/2026)", async () => {
    const { factId, messageId, caseId, saleId } = seedCleanFact();
    const assetId = attachToPiece(factId, messageId, {
      reading: {
        complete: true,
        model_pages: [1, 2, 3],
        prompt_injection_seen: false,
        first_annex_page: 20,
        pv_or_lease_pages: [22],
        named_occupant_pages: [],
      },
      extracted_facts: [
        { fact_key: "surface_m2", proposed_value: { value: 54 }, source_page: 3 },
        { fact_key: "surface_m2", proposed_value: { value: 70.1 }, source_page: 22 },
      ],
    });
    const otherFact = {
      id: uuid("fact"),
      case_id: caseId,
      message_id: messageId,
      sale_id: saleId,
      fact_key: "surface_m2",
      status: "pending",
      evidence_asset_id: assetId,
      source_page: 22,
      reviewed_by: null,
      proposed_value: { value: 70.1 },
      metadata: {},
      created_at: "2026-11-19T11:00:00Z",
    };
    db.information_agent_fact_candidates!.push(otherFact);
    const reasonsOfFact = async () => {
      mocks.rpc.mockClear();
      db.information_agent_auto_publication_decisions = [];
      await runAutoPublicationPass({ now: NOW });
      return recorded().find((args) => args.p_fact_id === factId)!.p_reasons;
    };
    expect(await reasonsOfFact()).not.toContain("other_value_in_reply");
    otherFact.source_page = 2;
    expect(await reasonsOfFact()).toContain("other_value_in_reply");
    otherFact.source_page = 22;
    otherFact.evidence_asset_id = uuid("asset");
    expect(await reasonsOfFact()).toContain("other_value_in_reply");
  });

  it("un autre fait du message pour ce champ, même de même valeur, renvoie en relecture ; une autre valeur pour la vente aussi", async () => {
    const { factId, messageId, caseId, saleId } = seedCleanFact();
    attachToPiece(factId, messageId);
    const otherFact = {
      id: uuid("fact"),
      case_id: caseId,
      message_id: messageId,
      sale_id: saleId,
      fact_key: "surface_m2",
      status: "pending",
      evidence_asset_id: null,
      reviewed_by: null,
      proposed_value: { value: "54" },
      metadata: {},
      created_at: "2026-11-19T11:00:00Z",
    };
    db.information_agent_fact_candidates!.push(otherFact);
    await runAutoPublicationPass({ now: NOW });
    expect(recorded().find((args) => args.p_fact_id === factId)!.p_reasons).toContain(
      "other_value_in_reply",
    );
    // Dans un autre message de la vente : seule une autre valeur en attente compte.
    mocks.rpc.mockClear();
    db.information_agent_auto_publication_decisions = [];
    otherFact.message_id = "message-autre";
    await runAutoPublicationPass({ now: NOW });
    expect(recorded().find((args) => args.p_fact_id === factId)).toMatchObject({
      p_outcome: "would_publish",
    });
    mocks.rpc.mockClear();
    db.information_agent_auto_publication_decisions = [];
    otherFact.proposed_value = { value: "62" };
    await runAutoPublicationPass({ now: NOW });
    expect(recorded().find((args) => args.p_fact_id === factId)!.p_reasons).toContain(
      "other_value_for_sale",
    );
  });

  it("une mise à prix et une occupation sont décidées, case vide seulement", async () => {
    const price = seedCleanFact({ factKey: "starting_price_eur", value: 95_000 });
    const occupancy = seedCleanFact({ factKey: "rooms_count" });
    const occupancyFact = db.information_agent_fact_candidates!.find(
      (row) => row.id === occupancy.factId,
    )!;
    Object.assign(occupancyFact, {
      fact_key: "occupancy_status",
      proposed_value: { value: "vacant" },
    });
    Object.assign(
      db.information_agent_auto_publication_arbitrations!.find(
        (row) => row.fact_id === occupancy.factId,
      )!,
      { value: null, value_text: "vacant" },
    );
    db.auction_sales!.find((row) => row.id === occupancy.saleId)!.occupancy_status = "unknown";
    await runAutoPublicationPass({ now: NOW });
    expect(recorded().map((args) => [args.p_fact_key, args.p_outcome])).toEqual([
      ["starting_price_eur", "would_publish"],
      ["occupancy_status", "would_publish"],
    ]);
    mocks.rpc.mockClear();
    db.information_agent_auto_publication_decisions = [];
    db.auction_sales!.find((row) => row.id === price.saleId)!.starting_price_eur = 90_000;
    db.auction_sales!.find((row) => row.id === occupancy.saleId)!.occupancy_status = "rented";
    await runAutoPublicationPass({ now: NOW });
    for (const args of recorded()) expect(args.p_reasons).toContain("field_not_empty");
  });
});

describe("passe du moteur : dates de visite", () => {
  const SLOTS = ["2026-12-03 14:00-16:00", "2026-12-04 10:00"];
  function seedVisit(slots = SLOTS) {
    db.information_agent_auto_publication_settings = [{ singleton: true, mode: "auto" }];
    const seeded = seedCleanFact({ factKey: "visit_information" });
    const sale = db.auction_sales!.find((row) => row.id === seeded.saleId)!;
    Object.assign(sale, {
      property_type: null,
      sale_date: "2026-12-10T13:00:00Z",
      visit_dates: ["Mardi 10 novembre 2026 à 9h"],
      sale_timezone: null,
    });
    const fact = db.information_agent_fact_candidates!.find((row) => row.id === seeded.factId)!;
    fact.proposed_value = { value: "phrase du message", slots };
    const message = db.information_agent_messages!.find((row) => row.id === seeded.messageId)!;
    message.body_text = "Une visite est organisée le 3 décembre 2026 de 14 h à 16 h.";
    Object.assign(db.information_agent_auto_publication_arbitrations!.at(-1)!, {
      value: null,
      value_text: slots.join(", "),
    });
    const informationCase = db.information_agent_cases!.find((row) => row.id === seeded.caseId)!;
    return { ...seeded, sale, fact, message, informationCase };
  }
  async function reasonsFor() {
    await runAutoPublicationPass({ now: NOW });
    return recorded().at(-1)?.p_reasons;
  }

  it("publie des dates à venir, avant l'audience, à côté de la visite passée de l'annonce", async () => {
    const { factId } = seedVisit();
    await runAutoPublicationPass({ now: NOW });
    expect(published()).toEqual([expect.objectContaining({ p_fact_id: factId })]);
  });

  it("la lecture du même corps par l'IA n'est pas une seconde visite", async () => {
    const { factId, fact } = seedVisit();
    db.information_agent_evidence_assets!.push({
      id: "asset-body",
      message_id: fact.message_id,
      metadata: { evidence_kind: "email_body" },
      "metadata->>evidence_kind": "email_body",
    });
    db.information_agent_fact_candidates!.push({
      ...fact,
      id: "fact-body",
      status: "conflict",
      evidence_asset_id: "asset-body",
      proposed_value: { value: "3 décembre" },
    });
    await runAutoPublicationPass({ now: NOW });
    expect(published().map((args) => args.p_fact_id)).toEqual([factId]);
  });

  it("type non établi, message d'avant l'annonce, visite contraire ou déjà acceptée : relecture", async () => {
    const unknown = seedVisit();
    unknown.informationCase.recipient_type = null;
    expect(await reasonsFor()).toEqual(["recipient_not_established"]);
    unknown.informationCase.recipient_type = "lawyer";
    unknown.informationCase.announced = false;
    expect(await reasonsFor()).toEqual(["publication_not_announced"]);
    unknown.informationCase.announced = true;
    for (const listed of ["Jeudi 3 décembre 2026 à 9h", "Mardi 1 décembre 2026 à 9h"]) {
      unknown.sale.visit_dates = [listed];
      expect(await reasonsFor()).toEqual(["visit_conflict"]);
    }
    unknown.sale.visit_dates = [];
    db.information_agent_fact_candidates!.push({
      ...unknown.fact,
      id: "fact-accepted",
      message_id: "message-older",
      status: "accepted",
      reviewed_by: "admin",
    });
    expect(await reasonsFor()).toEqual(["visit_conflict"]);
    expect(published()).toEqual([]);
  });

  it("confirmation d'une visite : publiée quand la fiche n'affiche plus la première", async () => {
    const { factId, fact } = seedVisit();
    const first: Row = {
      ...fact,
      id: "fact-first",
      message_id: "message-older",
      status: "accepted",
      reviewed_by: null,
    };
    db.information_agent_fact_candidates!.push(first);
    expect(await reasonsFor()).toEqual(["field_not_empty"]);
    first.hidden = true;
    await runAutoPublicationPass({ now: NOW });
    expect(published().map((args) => args.p_fact_id)).toEqual([factId]);
  });

  it("lecture des visites affichées en échec : rien n'est publié", async () => {
    const { fact } = seedVisit();
    db.information_agent_fact_candidates!.push({
      ...fact,
      id: "fact-first",
      message_id: "message-older",
      status: "accepted",
    });
    failures.preview_information_agent_reply_facts = { code: "PGRST301" };
    expect(await reasonsFor()).toEqual(expect.arrayContaining(["input_unreadable"]));
    expect(published()).toEqual([]);
  });

  it("lecture des destinataires en échec : rien n'est publié", async () => {
    seedVisit();
    failures.information_agent_case_recipients = { code: "PGRST301" };
    expect(await reasonsFor()).toEqual(expect.arrayContaining(["input_unreadable"]));
    expect(published()).toEqual([]);
  });
});
