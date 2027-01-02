import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  log: [] as string[],
  inserts: [] as Array<{ table: string; rows: Row[]; options?: unknown }>,
  failTable: null as string | null,
  failCode: undefined as string | undefined,
  /** Dernières colonnes lues, par table. */
  columns: {} as Record<string, string>,
  notify: vi.fn(),
}));

vi.mock("@/lib/privacy-request-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/privacy-request-notifications")>()),
  notifyPrivacyRequestReceived: state.notify,
}));

vi.mock("@/integrations/supabase/client.server", () => {
  function builder(table: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let mode: "select" | "delete" | "insert" = "select";
    let head = false;
    let pageRange: [number, number] | null = null;
    const run = () => {
      if (state.failTable === table) {
        return { data: null, count: null, error: { message: "boom", code: state.failCode } };
      }
      const rows = state.tables[table] ?? [];
      const matching = rows.filter((row) => filters.every((filter) => filter(row)));
      if (mode === "delete") {
        state.log.push(`delete:${table}:${matching.length}`);
        state.tables[table] = rows.filter((row) => !matching.includes(row));
        return { data: null, count: matching.length, error: null };
      }
      if (mode === "insert") return { data: null, count: null, error: null };
      const page = pageRange ? matching.slice(pageRange[0], pageRange[1] + 1) : matching;
      return { data: head ? null : page, count: matching.length, error: null };
    };
    const api: Record<string, unknown> = {
      select: (columns: string, options?: { head?: boolean }) => {
        state.columns[table] = columns;
        head = Boolean(options?.head);
        return api;
      },
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return api;
      },
      neq: (column: string, value: unknown) => {
        filters.push((row) => row[column] !== value);
        return api;
      },
      not: (column: string, operator: string, value: unknown) => {
        if (operator !== "is") throw new Error(`Unsupported negated operator: ${operator}`);
        filters.push((row) => (row[column] ?? null) !== value);
        return api;
      },
      is: (column: string, value: unknown) => {
        filters.push((row) => (row[column] ?? null) === value);
        return api;
      },
      in: (column: string, values: unknown[]) => {
        filters.push((row) => values.includes(row[column]));
        return api;
      },
      ilike: (column: string, pattern: string) => {
        // `_` and `%` are wildcards unless escaped with a backslash.
        let source = "";
        for (let index = 0; index < pattern.length; index++) {
          const char = pattern[index]!;
          if (char === "\\") {
            source += (pattern[++index] ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          } else if (char === "%") source += ".*";
          else if (char === "_") source += ".";
          else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        }
        const expression = new RegExp(`^${source}$`, "i");
        filters.push((row) => expression.test(String(row[column] ?? "")));
        return api;
      },
      order: () => api,
      range: (from: number, to: number) => {
        pageRange = [from, to];
        return api;
      },
      delete: () => {
        mode = "delete";
        return api;
      },
      insert: (rows: Row | Row[], options?: unknown) => {
        mode = "insert";
        state.inserts.push({ table, rows: Array.isArray(rows) ? rows : [rows], options });
        return api;
      },
      upsert: (rows: Row | Row[], options?: unknown) => {
        mode = "insert";
        state.inserts.push({ table, rows: Array.isArray(rows) ? rows : [rows], options });
        state.log.push(`upsert:${table}`);
        return api;
      },
      single: () =>
        Promise.resolve(
          mode === "insert"
            ? { data: { id: "new-request", ...state.inserts.at(-1)?.rows[0] }, error: null }
            : { data: run().data?.[0] ?? null, error: null },
        ),
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(run()).then(resolve, reject),
    };
    return api;
  }
  // Effacement des traces de réponses dans les fiches (migration 20261119100900) : une vente réécrite par
  // dossier transmis.
  const rpc = (functionName: string, args: { p_case_ids?: string[] }) => {
    state.log.push(`rpc:${functionName}:${(args.p_case_ids ?? []).join(",")}`);
    return Promise.resolve(
      state.failTable === "rpc"
        ? { data: null, error: { message: "boom" } }
        : { data: (args.p_case_ids ?? []).length, error: null },
    );
  };
  return { supabaseAdmin: { from: builder, rpc } };
});

import {
  collectProfessionalData,
  createProfessionalPrivacyRequest,
  eraseProfessionalData,
} from "./information-agent-professional-rights";
import { PROFESSIONAL_PRIVACY_SOURCE } from "./privacy-request-types";

const EMAIL = "Maitre_Dupont@Cabinet.example";
const CASE_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_CASE_ID = "22222222-2222-4222-8222-222222222222";
const MISSION_ID = "33333333-3333-4333-8333-333333333333";
const SALE_ID = "55555555-5555-4555-8555-555555555555";
const OTHER_SALE_ID = "66666666-6666-4666-8666-666666666666";
const LOOKALIKE_MISSION_ID = "44444444-4444-4444-8444-444444444444";

function seed() {
  state.tables = {
    information_agent_cases: [
      { id: CASE_ID, normalized_recipient_email: "maitre_dupont@cabinet.example" },
      { id: OTHER_CASE_ID, normalized_recipient_email: "autre@cabinet.example" },
    ],
    information_agent_missions: [
      {
        id: MISSION_ID,
        recipient_email: "Maitre_Dupont@cabinet.example",
        recipient_identity_keys: ["lawyer|lyon|dupont", "structure|domain|cabinet.example"],
      },
      // `_` is a wildcard in LIKE: this other address must never be selected.
      {
        id: LOOKALIKE_MISSION_ID,
        recipient_email: "maitreXdupont@cabinet.example",
        recipient_identity_keys: ["lawyer|lyon|autre"],
      },
    ],
    information_agent_messages: [
      { id: "m1", case_id: CASE_ID, mission_id: MISSION_ID, created_at: "2026-01-02T00:00:00Z" },
      {
        id: "m2",
        case_id: OTHER_CASE_ID,
        mission_id: LOOKALIKE_MISSION_ID,
        created_at: "2026-01-03",
      },
    ],
    information_agent_evidence_assets: [
      {
        case_id: CASE_ID,
        storage_bucket: "information-agent-evidence",
        storage_path: `${CASE_ID}/inbound/m1/pv.pdf`,
        metadata: { approved_public_path: "sale/pv.pdf" },
      },
      {
        case_id: OTHER_CASE_ID,
        storage_bucket: "information-agent-evidence",
        storage_path: `${OTHER_CASE_ID}/inbound/m2/autre.pdf`,
        metadata: {},
      },
    ],
    information_agent_fact_candidates: [],
    information_agent_thank_yous: [
      { case_id: CASE_ID, status: "sent", subject: "Re: Vente", body_text: "Merci" },
      { case_id: OTHER_CASE_ID, status: "sent", subject: "Re: Autre", body_text: "Merci" },
    ],
    information_agent_evidence_extractions: [],
    information_agent_contacts: [
      {
        id: "c1",
        normalized_email: "maitre_dupont@cabinet.example",
        email: "x",
        scope_sale_id: null,
        display_name: "Me Dupont",
        opposition_status: "none",
      },
      // Fiches propres à une vente : celle de cette adresse est effacée, l'opposée et l'autre restent.
      {
        id: "c2",
        normalized_email: "maitre_dupont@cabinet.example",
        scope_sale_id: SALE_ID,
        display_name: "Me Dupont",
        opposition_status: "none",
      },
      {
        id: "c3",
        normalized_email: "maitre_dupont@cabinet.example",
        scope_sale_id: OTHER_SALE_ID,
        display_name: null,
        opposition_status: "opposed",
      },
      {
        id: "c4",
        normalized_email: "autre@cabinet.example",
        scope_sale_id: SALE_ID,
        display_name: "Autre",
        opposition_status: "none",
      },
    ],
    information_agent_unrouted_messages: [
      { id: "u1", sender_email: "maitre_dupont@cabinet.example", subject: "Re: vente" },
      { id: "u2", sender_email: "autre@cabinet.example", subject: "Re: autre vente" },
    ],
    email_send_log: [
      { id: "l1", to_address: "maitre_dupont@cabinet.example", template_key: "agent_request" },
      { id: "l2", to_address: "maitre_dupont@cabinet.example", template_key: "agent_request" },
      { id: "l3", to_address: "autre@cabinet.example", template_key: "agent_request" },
    ],
    information_agent_autopilot_exclusions: [
      { identity_key: "address|maitre_dupont@cabinet.example", reason: "wrong_recipient" },
      { identity_key: "lawyer|lyon|dupont", reason: "wrong_recipient" },
      // Structure entière et autre professionnel : ni exportés, ni effacés.
      { identity_key: "structure|domain|cabinet.example", reason: "wrong_recipient" },
      { identity_key: "address|autre@cabinet.example", reason: "wrong_recipient" },
      { identity_key: "lawyer|lyon|autre", reason: "wrong_recipient" },
    ],
    data_subject_requests: [],
  };
  state.log = [];
  state.inserts = [];
  state.failTable = null;
  state.failCode = undefined;
}

beforeEach(() => {
  state.notify.mockReset();
  seed();
});

describe("createProfessionalPrivacyRequest", () => {
  it("enregistre une demande vérifiée sans compte, au nom de l'adresse normalisée", async () => {
    await expect(
      createProfessionalPrivacyRequest({ email: EMAIL, requestType: "erasure" }),
    ).resolves.toEqual({ created: true });
    const insert = state.inserts.find((entry) => entry.table === "data_subject_requests");
    expect(insert?.rows[0]).toMatchObject({
      user_id: null,
      requester_email: "maitre_dupont@cabinet.example",
      request_type: "erasure",
      identity_status: "verified",
      metadata: { source: PROFESSIONAL_PRIVACY_SOURCE },
    });
    // E1/E2 : l'exploitation et le demandeur sont prévenus, avec la demande enregistrée.
    expect(state.notify).toHaveBeenCalledWith(
      expect.objectContaining({ id: "new-request", request_type: "erasure" }),
    );
  });

  it("ne duplique pas une demande ouverte du même type pour la même adresse", async () => {
    state.tables.data_subject_requests = [
      {
        id: "r1",
        user_id: null,
        requester_email: "maitre_dupont@cabinet.example",
        request_type: "access",
        status: "received",
      },
    ];
    await expect(
      createProfessionalPrivacyRequest({ email: EMAIL, requestType: "access" }),
    ).resolves.toEqual({ created: false });
    expect(state.inserts).toEqual([]);
    expect(state.notify).not.toHaveBeenCalled();
    // Une demande d'un autre type reste possible.
    await expect(
      createProfessionalPrivacyRequest({ email: EMAIL, requestType: "erasure" }),
    ).resolves.toEqual({ created: true });
  });
});

describe("collectProfessionalData", () => {
  it("couvre dossiers, demandes, messages, pièces et registre, sans une autre adresse", async () => {
    const data = await collectProfessionalData(EMAIL);
    expect(data.email).toBe("maitre_dupont@cabinet.example");
    expect(data.cases).toHaveLength(1);
    expect(data.requests).toHaveLength(1);
    expect(data.requests[0]).toMatchObject({ id: MISSION_ID });
    expect(data.messages.map((message) => message.id)).toEqual(["m1"]);
    expect(data.files).toHaveLength(1);
    // Ligne globale et fiches par vente de cette adresse, pas celle d'une autre.
    expect(data.contacts.map((row) => row.id)).toEqual(["c1", "c2", "c3"]);
    // Les messages reçus sans dossier ouvert de cette adresse, pas ceux d'une autre.
    expect(data.unroutedMessages.map((row) => row.id)).toEqual(["u1"]);
    expect(data.thankYous).toEqual([
      expect.objectContaining({ caseId: CASE_ID, status: "sent", bodyText: "Merci" }),
    ]);
    // Le journal des emails envoyés à cette adresse, pas ceux d'une autre.
    expect(data.emailLog.map((row) => row.id)).toEqual(["l1", "l2"]);
    // Ses exclusions de l'envoi automatique : son adresse et son identité.
    expect(data.autopilotExclusions.map((row) => row.identity_key)).toEqual([
      "address|maitre_dupont@cabinet.example",
      "lawyer|lyon|dupont",
    ]);
  });
});

describe("demandes de droits dans l'export d'accès", () => {
  it("celles sans compte à cette adresse, avec le texte reçu, sans note ni issue internes", async () => {
    const own = { requester_email: "maitre_dupont@cabinet.example", user_id: null };
    state.tables.data_subject_requests = [
      { ...own, id: "r1", request_type: "objection", message: "Ne m'écrivez plus." },
      { ...own, id: "r2", user_id: "compte" },
      { ...own, id: "r3", requester_email: "autre@cabinet.example" },
    ];
    const data = await collectProfessionalData(EMAIL);
    expect(data.privacyRequests).toEqual([
      expect.objectContaining({ id: "r1", message: "Ne m'écrivez plus." }),
    ]);
    expect(state.columns.data_subject_requests).toBe(
      "id,request_type,status,message,submitted_at,completed_at",
    );
  });
});

describe("remerciements dans l'export d'accès", () => {
  it("un remerciement non envoyé n'est pas une donnée transmise", async () => {
    Object.assign(state.tables.information_agent_thank_yous![0]!, {
      status: "skipped",
      reason: "nothing_useful",
    });
    expect((await collectProfessionalData(EMAIL)).thankYous).toEqual([]);
  });

  it.each(["PGRST205", "42P01"])("table absente (%s) : l'export aboutit", async (code) => {
    state.failTable = "information_agent_thank_yous";
    state.failCode = code;
    const data = await collectProfessionalData(EMAIL);
    expect(data.thankYous).toEqual([]);
    expect(data.messages).toHaveLength(1);
  });

  it("table illisible : l'export échoue plutôt que d'être incomplet sans le dire", async () => {
    state.failTable = "information_agent_thank_yous";
    await expect(collectProfessionalData(EMAIL)).rejects.toMatchObject({ message: "boom" });
  });
});

describe("eraseProfessionalData", () => {
  it("met les fichiers en file, enregistre l'opposition puis efface dossiers et demandes", async () => {
    const report = await eraseProfessionalData(EMAIL);

    expect(report).toEqual({
      deletedRows: {
        information_agent_contacts: 1,
        information_agent_unrouted_messages: 1,
        email_send_log: 2,
        information_agent_autopilot_exclusions: 2,
        "auction_sales.information_agent_verified_facts": 1,
        information_agent_cases: 1,
        information_agent_missions: 1,
      },
      storageObjectsQueued: 1,
      oppositionRecorded: true,
    });
    const queued = state.inserts.find((entry) => entry.table === "sale_retention_storage_queue");
    expect(queued?.rows).toEqual([
      { bucket: "information-agent-evidence", object_path: `${CASE_ID}/inbound/m1/pv.pdf` },
    ]);
    // Ordre : fichiers, opposition, fiches par vente, traces des réponses dans les fiches (avant les dossiers,
    // qui emportent les faits), puis dossiers et demandes.
    expect(state.log).toEqual([
      "upsert:sale_retention_storage_queue",
      "upsert:information_agent_contacts",
      "delete:information_agent_contacts:1",
      "delete:information_agent_unrouted_messages:1",
      "delete:email_send_log:2",
      "delete:information_agent_autopilot_exclusions:2",
      `rpc:forget_information_agent_verified_facts:${CASE_ID}`,
      "delete:information_agent_cases:1",
      "delete:information_agent_missions:1",
    ]);
    const opposition = state.inserts.find((entry) => entry.table === "information_agent_contacts");
    expect(opposition?.rows[0]).toMatchObject({
      email: "maitre_dupont@cabinet.example",
      opposition_status: "opposed",
      scope_sale_id: null,
    });
    // La ligne globale opposée ne garde que l'adresse : nom, source et relevé sont vidés.
    expect(opposition?.rows[0]).toMatchObject({
      display_name: null,
      role: "source_contact",
      source_name: null,
      source_url: null,
      source_kind: null,
      source_directory_name: null,
      observed_at: null,
      observed_by: null,
      observed_by_user_id: null,
      provenance: [],
      metadata: {},
    });
    // La fiche par vente non opposée de l'adresse est effacée ; l'opposée et celle d'un autre restent.
    expect((state.tables.information_agent_contacts ?? []).map((row) => row.id)).toEqual([
      "c1",
      "c3",
      "c4",
    ]);
    // Le message sans dossier ouvert d'un autre professionnel reste.
    expect((state.tables.information_agent_unrouted_messages ?? []).map((row) => row.id)).toEqual([
      "u2",
    ]);
    // Les lignes du journal des emails envoyés à un autre professionnel restent.
    expect((state.tables.email_send_log ?? []).map((row) => row.id)).toEqual(["l3"]);
    expect(
      (state.tables.information_agent_autopilot_exclusions ?? []).map((row) => row.identity_key),
    ).toEqual([
      "structure|domain|cabinet.example",
      "address|autre@cabinet.example",
      "lawyer|lyon|autre",
    ]);
    // Les données d'un autre professionnel et la demande au nom approchant restent.
    expect((state.tables.information_agent_cases ?? []).map((row) => row.id)).toEqual([
      OTHER_CASE_ID,
    ]);
    expect((state.tables.information_agent_missions ?? []).map((row) => row.id)).toEqual([
      LOOKALIKE_MISSION_ID,
    ]);
  });

  it("n'efface rien si la mise en file des fichiers échoue", async () => {
    state.failTable = "sale_retention_storage_queue";
    await expect(eraseProfessionalData(EMAIL)).rejects.toThrow("storage queue failed");
    expect(state.log.filter((entry) => entry.startsWith("delete:"))).toEqual([]);
    expect(state.tables.information_agent_cases).toHaveLength(2);
  });

  it("échoue franchement si le journal des envois ne peut pas être effacé, sans recopier l'erreur de la base", async () => {
    state.failTable = "email_send_log";
    const failure = await eraseProfessionalData(EMAIL).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("Professional erasure failed on email_send_log");
    expect((failure as Error).message).not.toContain("boom");
    // Les dossiers ne sont pas effacés : l'administrateur relance après correction.
    expect(state.tables.information_agent_cases).toHaveLength(2);
  });

  it("n'efface pas les dossiers si les traces des réponses ne peuvent pas être retirées des fiches", async () => {
    state.failTable = "rpc";
    const failure = await eraseProfessionalData(EMAIL).catch((error: unknown) => error);
    expect((failure as Error).message).toBe(
      "Professional erasure failed on auction_sales.raw_payload",
    );
    expect(state.tables.information_agent_cases).toHaveLength(2);
  });

  it("est idempotent : une seconde exécution n'efface plus rien", async () => {
    await eraseProfessionalData(EMAIL);
    const second = await eraseProfessionalData(EMAIL);
    expect(second.deletedRows).toEqual({
      information_agent_contacts: 0,
      information_agent_unrouted_messages: 0,
      email_send_log: 0,
      information_agent_autopilot_exclusions: 0,
      "auction_sales.information_agent_verified_facts": 0,
      information_agent_cases: 0,
      information_agent_missions: 0,
    });
    expect(second.storageObjectsQueued).toBe(0);
  });
});
