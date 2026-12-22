import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Messages reçus sans jeton de dossier : sonde automatique d'aller-retour, réponse rattachée par l'adresse exacte de
 * son expéditeur authentifié, reprise des messages laissés sans dossier. Base simulée en mémoire, avec les filtres
 * utilisés ; le fournisseur n'expose volontairement aucun envoi.
 */
const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  get: vi.fn(),
  rpc: vi.fn(),
  globalLimit: vi.fn(),
  tables: {} as Record<string, Array<Record<string, unknown>>>,
}));
type Row = Record<string, unknown>;

vi.mock("@/lib/rate-limit", () => ({ enforceGlobalRateLimit: mocks.globalLimit }));
vi.mock("resend", () => ({
  Resend: class {
    webhooks = { verify: mocks.verify };
    emails = { receiving: { get: mocks.get } };
  },
}));
vi.mock("@/integrations/supabase/client.server", () => {
  const UNIQUE: Record<string, string> = {
    information_agent_messages: "provider_message_id",
    information_agent_inbound_jobs: "provider_email_id",
    information_agent_unrouted_messages: "provider_email_id",
    information_agent_contacts: "email",
  };
  class Query {
    private filters: Array<(row: Row) => boolean> = [];
    private values: Row | null = null;
    private max = Infinity;
    constructor(private readonly table: string) {}
    private get rows() {
      return (mocks.tables[this.table] ??= []);
    }
    private where(keep: (row: Row) => boolean) {
      this.filters.push(keep);
      return this;
    }
    select() {
      return this;
    }
    order() {
      return this;
    }
    eq(column: string, value: unknown) {
      return this.where((row) => row[column] === value);
    }
    in(column: string, values: unknown[]) {
      return this.where((row) => values.includes(row[column]));
    }
    is(column: string, value: null) {
      return this.where((row) => (row[column] ?? null) === value);
    }
    not(column: string) {
      return this.where((row) => (row[column] ?? null) !== null);
    }
    /** Seul usage : `colonne.is.null,colonne.lt.<date>`. */
    or(expression: string) {
      const [, column, date] = /^(\w+)\.is\.null,\1\.lt\.(.+)$/.exec(expression)!;
      return this.where((row) => !row[column] || String(row[column]) < date);
    }
    limit(count: number) {
      this.max = count;
      return this;
    }
    update(values: Row) {
      this.values = values;
      return this;
    }
    async insert(row: Row) {
      const key = UNIQUE[this.table];
      if (this.rows.some((other) => other[key] === row[key])) return { error: { code: "23505" } };
      this.rows.push({ ...row });
      return { error: null };
    }
    async upsert(row: Row, { ignoreDuplicates = false } = {}) {
      const key = UNIQUE[this.table];
      const existing = this.rows.find((other) => other[key] === row[key]);
      if (!existing) this.rows.push({ ...row });
      else if (!ignoreDuplicates) Object.assign(existing, row);
      return { error: null };
    }
    private run() {
      const found = this.rows
        .filter((row) => this.filters.every((keep) => keep(row)))
        .slice(0, this.max);
      if (this.values) for (const row of found) Object.assign(row, this.values);
      return found;
    }
    async maybeSingle() {
      return { data: this.run()[0] ?? null, error: null };
    }
    single() {
      return this.maybeSingle();
    }
    then(resolve: (value: unknown) => unknown) {
      return Promise.resolve({ data: this.run(), error: null }).then(resolve);
    }
  }
  return { supabaseAdmin: { from: (table: string) => new Query(table), rpc: mocks.rpc } };
});

import {
  processInformationAgentInboundWebhook,
  recoverUnroutedInboundMessages,
} from "@/lib/information-agent-inbound";
import { roundtripProbeAddress } from "@/lib/information-agent/roundtrip-probe-token";

const DOMAIN = "reponses.immojudis.test";
const SENDER = "enquete@reponses.immojudis.test";
const LAWYER = "maitre@example.test";
const SECRET = "s".repeat(40);
const ENV = {
  NODE_ENV: "test",
  RESEND_API_KEY: "fixture-key",
  RESEND_WEBHOOK_SECRET: "fixture-secret",
  INFORMATION_AGENT_INBOUND_DOMAIN: DOMAIN,
  INFORMATION_AGENT_EMAIL_FROM: `Immojudis <${SENDER}>`,
  INFORMATION_AGENT_PORTAL_SECRET: SECRET,
} as const;
const PASS = { spf: "pass", dkim: "pass", dmarc: "pass" };
const NOW = new Date("2026-12-22T10:00:00.000Z");
const RECEIVED_AT = "2026-12-07T10:00:00.000Z";

const openCase = (id: string, overrides: Row = {}): Row => ({
  id: `case-${id}`,
  sale_id: `sale-${id}`,
  inbound_token: `${id.repeat(8)}-${id.repeat(4)}-4${id.repeat(3)}-8${id.repeat(3)}-${id.repeat(12)}`,
  initiator_mission_id: `mission-${id}`,
  normalized_recipient_email: LAWYER,
  subject: "Demande de pièces",
  status: "sent",
  sent_at: "2026-12-01T10:00:00.000Z",
  updated_at: "2026-12-01T10:00:00.000Z",
  metadata: {},
  ...overrides,
});

function base(cases: Row[]) {
  mocks.tables = {
    information_agent_cases: cases,
    information_agent_missions: cases.map((row) => ({
      id: row.initiator_mission_id,
      case_id: row.id,
      user_id: "admin-1",
      metadata: {},
    })),
    information_agent_messages: [],
    information_agent_inbound_jobs: [],
    information_agent_contacts: [],
    information_agent_unrouted_messages: [],
  };
  return mocks.tables;
}

function incoming({
  to = SENDER,
  from = `Maître Dupont <${LAWYER}>`,
  text = "La surface habitable est de 84 m².",
  html = null as string | null,
  authentication = PASS as Record<string, string> | null,
  receivedAt = RECEIVED_AT,
  headers = {} as Record<string, string>,
} = {}) {
  mocks.verify.mockReturnValue({
    type: "email.received",
    created_at: receivedAt,
    data: {
      email_id: "provider-1",
      created_at: receivedAt,
      from,
      to: [to],
      received_for: [to],
      subject: "Vente du 20 janvier",
      attachments: [{ id: "a" }],
    },
  });
  mocks.get.mockResolvedValue({
    data: {
      from,
      to: [to],
      subject: "Vente du 20 janvier",
      text,
      html,
      created_at: receivedAt,
      authentication,
      headers,
    },
    error: null,
  });
}

const webhook = () =>
  processInformationAgentInboundWebhook({
    request: new Request("https://example.test/api/webhooks/resend/information-agent", {
      method: "POST",
      headers: { "svix-id": "id", "svix-timestamp": "t", "svix-signature": "s" },
      body: "signed local fixture",
    }),
    env: ENV,
    deferProcessing: true,
  });

const rpcNames = () => mocks.rpc.mock.calls.map(([name]) => name);

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  mocks.rpc.mockResolvedValue({ data: true, error: null });
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
});

describe("sonde d'aller-retour reçue par le webhook", () => {
  const probeAddress = ({ id = 7, minutes = 90, secret = SECRET } = {}) =>
    roundtripProbeAddress(
      { probeId: id, expiresAt: new Date(NOW.getTime() + minutes * 60_000) },
      DOMAIN,
      secret,
    );
  const probe = (overrides: Parameters<typeof incoming>[0] = {}) =>
    incoming({ to: probeAddress(), from: ENV.INFORMATION_AGENT_EMAIL_FROM, ...overrides });
  const nothingStored = (tables: Record<string, Row[]>) => {
    expect(tables.information_agent_messages).toEqual([]);
    expect(tables.information_agent_unrouted_messages).toEqual([]);
    expect(tables.information_agent_inbound_jobs).toEqual([]);
    expect(tables.information_agent_contacts).toEqual([]);
  };

  it("signée, à temps, de notre expéditeur authentifié : inscrit la preuve, et rien d'autre", async () => {
    const tables = base([openCase("1")]);
    probe();
    expect(await webhook()).toEqual({ accepted: true, ignored: true });
    expect(mocks.rpc.mock.calls).toEqual([
      [
        "prove_information_agent_roundtrip_probe",
        { p_probe_id: 7, p_provider_email_id: "provider-1", p_now: NOW.toISOString() },
      ],
    ]);
    nothingStored(tables);
  });

  it.each([
    ["périmée", { to: probeAddress({ minutes: -1 }) }, "expired", 0],
    [
      "envoyée par un tiers qui connaît le jeton",
      { from: "Tiers <tiers@example.test>" },
      "sender_mismatch",
      0,
    ],
    [
      "non authentifiée",
      { authentication: { spf: "pass", dkim: "pass", dmarc: "fail" } },
      "sender_not_authenticated",
      1,
    ],
    ["sans verdict du fournisseur", { authentication: null }, "sender_authentication_missing", 1],
  ] as const)(
    "%s : aucune preuve, la raison est gardée",
    async (_label, overrides, code, reads) => {
      const tables = base([]);
      probe(overrides);
      expect(await webhook()).toEqual({ accepted: true, ignored: true });
      expect(mocks.rpc.mock.calls).toEqual([
        ["refuse_information_agent_roundtrip_probe", { p_probe_id: 7, p_refusal_code: code }],
      ]);
      expect(mocks.get).toHaveBeenCalledTimes(reads);
      nothingStored(tables);
    },
  );

  it("forgée (autre secret, numéro changé) : message ordinaire sans jeton, jamais une preuve", async () => {
    for (const to of [
      probeAddress({ secret: "x".repeat(40) }),
      probeAddress().replace("sonde-7.", "sonde-8."),
    ]) {
      const tables = base([]);
      probe({ to, from: "Tiers <tiers@example.test>" });
      expect(await webhook()).toMatchObject({ ignoredReason: "no_token" });
      expect(mocks.rpc).not.toHaveBeenCalled();
      expect(tables.information_agent_unrouted_messages).toHaveLength(1);
    }
  });

  it("journalise les verdicts en valeurs fermées, et une preuve déjà inscrite, sans adresse", async () => {
    base([]);
    probe({ authentication: { spf: "pass", dkim: "enquete@example.test", dmarc: "fail" } });
    await webhook();
    const refused = String(vi.mocked(console.warn).mock.calls.at(-1)?.[0]);
    expect(JSON.parse(refused)).toMatchObject({ spf: "pass", dkim: "unknown", dmarc: "fail" });
    expect(refused).not.toContain("@");

    mocks.rpc.mockResolvedValue({ data: false, error: null });
    probe();
    await webhook();
    expect(JSON.parse(String(vi.mocked(console.info).mock.calls.at(-1)?.[0]))).toMatchObject({
      outcome: "already_settled",
      dmarc: "pass",
    });
  });

  it("de notre expéditeur mais signature non reconnue (secret changé) : ignorée, jamais un message à traiter", async () => {
    const tables = base([]);
    probe({ to: probeAddress({ secret: "x".repeat(40) }) });
    expect(await webhook()).toEqual({ accepted: true, ignored: true });
    expect(mocks.rpc).not.toHaveBeenCalled();
    nothingStored(tables);
    expect(String(vi.mocked(console.warn).mock.calls.at(-1)?.[0])).toContain(
      "unrecognized_signature",
    );
  });

  it("fournisseur ou base en panne : l'erreur remonte, la livraison sera rejouée", async () => {
    base([]);
    probe();
    mocks.get.mockResolvedValueOnce({ data: null, error: { name: "internal", statusCode: 500 } });
    await expect(webhook()).rejects.toThrow("Inbound email read failed");
    mocks.rpc.mockResolvedValueOnce({ data: null, error: new Error("base indisponible") });
    await expect(webhook()).rejects.toThrow("base indisponible");
  });
});

describe("réponse sans jeton", () => {
  it("un seul dossier ouvert pour l'adresse authentifiée : rattachée, mise en file, mode tracé", async () => {
    const tables = base([
      openCase("1"),
      openCase("2", { normalized_recipient_email: "autre@example.test" }),
    ]);
    incoming();
    expect(await webhook()).toMatchObject({ caseId: "case-1", processingStatus: "queued" });
    expect(tables.information_agent_messages).toEqual([
      expect.objectContaining({
        case_id: "case-1",
        provider_message_id: "provider-1",
        metadata: expect.objectContaining({
          channel: "email_without_token",
          sender_matches_recipient: true,
          sender_authentication: expect.objectContaining({ status: "pass" }),
        }),
      }),
    ]);
    expect(tables.information_agent_inbound_jobs).toEqual([
      expect.objectContaining({ case_id: "case-1", provider_email_id: "provider-1" }),
    ]);
    expect(tables.information_agent_unrouted_messages).toEqual([]);
    // Une seule lecture, plafonnée ; et ce message ne prouve pas l'adresse à jeton.
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(mocks.globalLimit).toHaveBeenCalledTimes(1);
    expect(rpcNames()).not.toContain("record_information_agent_roundtrip_reply_proof");
  });

  it("livraison rejouée : ni doublon, ni nouveau dossier, même si un second dossier s'est ouvert depuis", async () => {
    const tables = base([openCase("1")]);
    incoming();
    await webhook();
    tables.information_agent_cases.push(openCase("2"));
    expect(await webhook()).toMatchObject({ caseId: "case-1" });
    expect(tables.information_agent_messages).toHaveLength(1);
    expect(tables.information_agent_inbound_jobs).toHaveLength(1);
  });

  it.each([
    ["deux dossiers ouverts pour la même adresse", [openCase("1"), openCase("2")], {}],
    [
      "aucun dossier pour cette adresse",
      [openCase("1", { normalized_recipient_email: "autre@example.test" })],
      {},
    ],
    ["dossier clos", [openCase("1", { status: "completed" })], {}],
    ["dossier jamais envoyé", [openCase("1", { status: "sending", sent_at: null })], {}],
    [
      "dossier envoyé après la réception",
      [openCase("1", { sent_at: "2026-12-08T10:00:00.000Z" })],
      {},
    ],
    [
      "second dossier ouvert à la réception, clos depuis",
      [
        openCase("1"),
        openCase("2", { status: "completed", updated_at: "2026-12-10T10:00:00.000Z" }),
      ],
      {},
    ],
    ["expéditeur non authentifié", [openCase("1")], { authentication: null }],
    ["authentification échouée", [openCase("1")], { authentication: { dmarc: "fail" } }],
  ] as const)("%s : non rattachée, comme avant", async (_label, cases, overrides) => {
    const tables = base([...cases]);
    incoming(overrides);
    expect(await webhook()).toMatchObject({ ignored: true, ignoredReason: "no_token" });
    expect(tables.information_agent_messages).toEqual([]);
    expect(tables.information_agent_unrouted_messages).toEqual([
      expect.objectContaining({ reason: "no_token", recovery_status: "not_attachable" }),
    ]);
  });

  describe("ce que le message cite de son dossier", () => {
    const real = (id: string, start: string) =>
      openCase(id, { id: `${start}-0000-4000-8000-000000000000` });
    const one = () => real("1", "aaaa1111");
    const two = () => real("2", "bbbb2222");
    const token = (row: Row) => `enquete+${row.inbound_token}@${DOMAIN}`;

    it.each([
      ["sa référence", "> Référence de suivi : IJ-AAAA1111"],
      ["son adresse de réponse", `Le 1 déc., Immojudis a écrit :\n> ${token(one())}`],
    ])("%s, dans l'historique : rattachée", async (_label, quoted) => {
      base([one()]);
      incoming({ text: `La vente est maintenue.\n${quoted}` });
      expect(await webhook()).toMatchObject({ caseId: one().id });
    });

    it.each([
      ["la référence d'un autre dossier", { text: "> Référence de suivi : IJ-CCCC3333" }],
      [
        "le jeton d'un dossier disparu",
        { text: `> enquete+${"9".repeat(8)}-9999-4999-8999-${"9".repeat(12)}@${DOMAIN}` },
      ],
      ["un jeton tronqué", { text: `> enquete+11111111-11@${DOMAIN}` }],
      [
        "un autre jeton, dans le HTML cité seulement",
        {
          html: `<blockquote class="gmail_quote"><a href="mailto:${token(two()).replace("+", "%2B").replace("@", "%40")}">x</a></blockquote>`,
        },
      ],
      ["deux références", { text: "> IJ-AAAA1111\n> IJ-BBBB2222" }],
      [
        "son jeton, mais la référence d'un autre dossier",
        { text: `> ${token(one())}\n> IJ-BBBB2222` },
      ],
    ])("%s : non rattachée, même avec un seul dossier ouvert", async (_label, message) => {
      const tables = base([one()]);
      incoming(message);
      expect(await webhook()).toMatchObject({ ignoredReason: "no_token" });
      expect(tables.information_agent_messages).toEqual([]);
      expect(tables.information_agent_unrouted_messages).toHaveLength(1);
    });

    it("deux dossiers ouverts : le jeton cité désigne le sien ; la référence seule ne suffit pas", async () => {
      base([one(), two()]);
      incoming({ text: `> ${token(two())}` });
      expect(await webhook()).toMatchObject({ caseId: two().id });
      base([one(), two()]);
      incoming({ text: "> IJ-BBBB2222" });
      expect(await webhook()).toMatchObject({ ignoredReason: "no_token" });
    });

    it("jeton valide cité par un autre expéditeur, ou sans authentification : non rattachée", async () => {
      for (const overrides of [{ from: "Tiers <tiers@example.test>" }, { authentication: null }]) {
        const tables = base([one()]);
        incoming({ text: `> ${token(one())}`, ...overrides });
        expect(await webhook()).toMatchObject({ ignoredReason: "no_token" });
        expect(tables.information_agent_messages).toEqual([]);
      }
    });
  });

  it("limite de lecture des dossiers atteinte : liste peut-être incomplète, non rattachée", async () => {
    const closed = Array.from({ length: 19 }, (_, index) =>
      openCase("2", { id: `closed-${index}`, status: "completed" }),
    );
    base([openCase("1"), ...closed]);
    incoming();
    expect(await webhook()).toMatchObject({ ignoredReason: "no_token" });
    base([openCase("1"), ...closed.slice(1)]);
    incoming();
    expect(await webhook()).toMatchObject({ caseId: "case-1" });
  });

  it("opposition : enregistrée d'abord, puis le dossier passe en relecture, aucune lecture lancée", async () => {
    const tables = base([openCase("1")]);
    incoming({ text: "STOP" });
    expect(await webhook()).toMatchObject({ caseId: "case-1", processingStatus: "review" });
    expect(tables.information_agent_contacts).toEqual([
      expect.objectContaining({ email: LAWYER, opposition_status: "opposed" }),
    ]);
    expect(tables.information_agent_inbound_jobs).toEqual([]);
  });

  it("opposition : enregistrée même si le rattachement échoue ensuite", async () => {
    const tables = base([openCase("1")]);
    tables.information_agent_missions.length = 0;
    incoming({ text: "STOP" });
    await expect(webhook()).rejects.toThrow("Case initiator mission not found");
    expect(tables.information_agent_contacts).toHaveLength(1);
  });

  it("opposition sans dossier unique : enregistrée, message non rattaché", async () => {
    const tables = base([openCase("1"), openCase("2")]);
    incoming({ text: "STOP" });
    expect(await webhook()).toMatchObject({ ignoredReason: "no_token", oppositionRecorded: true });
    expect(tables.information_agent_contacts).toHaveLength(1);
  });

  it("réponse automatique d'absence : rattachée et ignorée, le dossier attend toujours", async () => {
    const tables = base([openCase("1")]);
    incoming({ headers: { "auto-submitted": "auto-replied" } });
    expect(await webhook()).toMatchObject({ processingStatus: "ignored" });
    expect(tables.information_agent_cases[0].status).toBe("sent");
    expect(tables.information_agent_unrouted_messages).toEqual([]);
  });
});

describe("reprise des messages non rattachés", () => {
  const waiting = (overrides: Row = {}): Row => ({
    id: "unrouted-1",
    provider_email_id: "provider-1",
    sender_email: LAWYER,
    received_at: RECEIVED_AT,
    reason: "no_token",
    sender_authentication: "pass",
    status: "pending",
    recovery_status: null,
    recovery_checked_at: null,
    recovery_attempts: 0,
    ...overrides,
  });
  const NOTHING = { attached: 0, notAttachable: 0, unavailable: 0, exhausted: 0, failed: 0 };
  const recover = (now = NOW) => recoverUnroutedInboundMessages({ env: ENV, now });

  it("relit le message par son identifiant, le rattache et le sort de la liste", async () => {
    const tables = base([openCase("1")]);
    tables.information_agent_unrouted_messages.push(waiting());
    incoming();
    expect(await recover()).toEqual({ ...NOTHING, attached: 1 });
    expect(mocks.get).toHaveBeenCalledWith("provider-1", expect.anything());
    expect(tables.information_agent_inbound_jobs).toHaveLength(1);
    expect(tables.information_agent_unrouted_messages[0]).toMatchObject({
      status: "handled",
      handled_at: NOW.toISOString(),
      recovery_status: "attached",
      recovered_case_id: "case-1",
    });
    // Second passage : plus rien à reprendre.
    expect(await recover()).toEqual(NOTHING);
  });

  it("rejouée après une coupure entre le rattachement et la marque : aucun doublon", async () => {
    const tables = base([openCase("1")]);
    tables.information_agent_unrouted_messages.push(waiting());
    incoming();
    await recover();
    Object.assign(tables.information_agent_unrouted_messages[0], waiting());
    expect(await recover()).toMatchObject({ attached: 1, failed: 0 });
    expect(tables.information_agent_messages).toHaveLength(1);
    expect(tables.information_agent_inbound_jobs).toHaveLength(1);
  });

  it("message effacé chez le fournisseur : reste à traiter, avec son motif, sans nouvel essai", async () => {
    const tables = base([openCase("1")]);
    tables.information_agent_unrouted_messages.push(waiting());
    mocks.get.mockResolvedValue({ data: null, error: { name: "not_found", statusCode: 404 } });
    expect(await recover()).toMatchObject({ unavailable: 1, failed: 0 });
    expect(tables.information_agent_unrouted_messages[0]).toMatchObject({
      status: "pending",
      recovery_status: "provider_unavailable",
    });
    await recover();
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it("panne passagère : comptée en échec, réessayée dix minutes plus tard", async () => {
    const tables = base([openCase("1")]);
    tables.information_agent_unrouted_messages.push(waiting());
    mocks.get.mockResolvedValueOnce({ data: null, error: { name: "internal", statusCode: 500 } });
    expect(await recover()).toMatchObject({ failed: 1 });
    expect(tables.information_agent_unrouted_messages[0]).toMatchObject({
      status: "pending",
      recovery_status: null,
    });
    incoming();
    expect(await recover(new Date(NOW.getTime() + 9 * 60_000))).toMatchObject({ attached: 0 });
    expect(await recover(new Date(NOW.getTime() + 11 * 60_000))).toMatchObject({ attached: 1 });
  });

  it("trop d'essais en échec : laissé à un administrateur, avec son motif, et plus relu", async () => {
    const tables = base([openCase("1")]);
    tables.information_agent_unrouted_messages.push(waiting({ recovery_attempts: 22 }));
    mocks.get.mockResolvedValue({ data: null, error: { name: "internal", statusCode: 500 } });
    const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
    expect(await recover()).toEqual({ ...NOTHING, failed: 1 });
    expect(await recover(later(11))).toEqual({ ...NOTHING, exhausted: 1 });
    expect(tables.information_agent_unrouted_messages[0]).toMatchObject({
      status: "pending",
      recovery_status: "attempts_exhausted",
      recovery_attempts: 24,
    });
    expect(await recover(later(60))).toEqual(NOTHING);
    expect(mocks.get).toHaveBeenCalledTimes(2);
  });

  it("deux dossiers que rien ne départage : écarté une fois pour toutes", async () => {
    const tables = base([openCase("1"), openCase("2")]);
    tables.information_agent_unrouted_messages.push(waiting());
    incoming();
    expect(await recover()).toMatchObject({ notAttachable: 1 });
    tables.information_agent_cases.pop();
    expect(await recover()).toMatchObject({ attached: 0, notAttachable: 0 });
  });

  it.each([
    ["expéditeur non authentifié", { sender_authentication: "unverified" }],
    ["autre motif", { reason: "case_not_open" }],
    ["déjà traité par un administrateur", { status: "handled" }],
  ])("%s : jamais repris", async (_label, overrides) => {
    const tables = base([openCase("1")]);
    tables.information_agent_unrouted_messages.push(waiting(overrides));
    await recover();
    expect(mocks.get).not.toHaveBeenCalled();
    expect(tables.information_agent_messages).toEqual([]);
  });
});
