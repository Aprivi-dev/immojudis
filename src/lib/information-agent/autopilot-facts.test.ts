import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Faits du registre lus par le pilote : la date de relevé de la VENTE COURANTE ne doit jamais être coupée par la
 * limite de lecture, même pour un avocat relevé sur des dizaines d'autres ventes. Base simulée en mémoire : filtres
 * d'égalité et limite appliqués comme en base.
 */
const db = vi.hoisted(() => ({
  contacts: [] as Array<Record<string, unknown>>,
  /** Réponses des fonctions de la base (dates de première collecte), et appels reçus. */
  rpc: {} as Record<string, { data: unknown; error: unknown }>,
  rpcCalls: [] as Array<[string, unknown]>,
  cases: [] as Array<Record<string, unknown>>,
  missions: [] as Array<Record<string, unknown>>,
  internalDomains: [{ domain: "immojudis.com" }] as Array<Record<string, unknown>>,
}));

vi.mock("@/integrations/supabase/client.server", () => {
  type Row = Record<string, unknown>;
  const tables: Record<string, () => Row[]> = {
    information_agent_contacts: () => db.contacts,
    information_agent_cases: () => db.cases,
    information_agent_missions: () => db.missions,
    information_agent_internal_domains: () => db.internalDomains,
  };
  class Query {
    private filters: Array<(row: Row) => boolean> = [];
    private max = Number.POSITIVE_INFINITY;
    constructor(private readonly table: string) {}
    select() {
      return this;
    }
    eq(column: string, value: unknown) {
      this.filters.push((row) => (row[column] ?? null) === value);
      return this;
    }
    in(column: string, values: unknown[]) {
      this.filters.push((row) => values.includes(row[column] ?? null));
      return this;
    }
    not(column: string, operator: "is", value: null) {
      expect([operator, value]).toEqual(["is", null]);
      this.filters.push((row) => (row[column] ?? null) !== null);
      return this;
    }
    overlaps(column: string, values: unknown[]) {
      this.filters.push((row) =>
        ((row[column] as unknown[]) ?? []).some((v) => values.includes(v)),
      );
      return this;
    }
    like(column: string, pattern: string) {
      const suffix = pattern.replace(/^%/, "");
      this.filters.push((row) => String(row[column] ?? "").endsWith(suffix));
      return this;
    }
    ilike(column: string, pattern: string) {
      return this.like(column, pattern);
    }
    contains(column: string, values: unknown[]) {
      this.filters.push((row) =>
        values.every((v) => ((row[column] as unknown[]) ?? []).includes(v)),
      );
      return this;
    }
    containedBy(column: string, values: unknown[]) {
      this.filters.push((row) =>
        ((row[column] as unknown[]) ?? []).every((v) => values.includes(v)),
      );
      return this;
    }
    order(column: string, options: { ascending: boolean }) {
      expect([column, options]).toEqual(["sent_at", { ascending: false }]);
      return this;
    }
    limit(count: number) {
      this.max = count;
      return this;
    }
    then(onFulfilled: (value: { data: unknown; error: null }) => unknown) {
      const rows = tables[this.table]().filter((row) => this.filters.every((keep) => keep(row)));
      return Promise.resolve({ data: rows.slice(0, this.max), error: null }).then(onFulfilled);
    }
  }
  return {
    supabaseAdmin: {
      from: (table: string) => new Query(table),
      rpc: async (name: string, args: unknown) => {
        db.rpcCalls.push([name, args]);
        return db.rpc[name] ?? { data: null, error: { message: `fonction inconnue : ${name}` } };
      },
    },
  };
});

import {
  loadAutopilotAlreadyInformed,
  loadAutopilotFirstRecordedAt,
  loadAutopilotHistoryFacts,
  loadAutopilotRegistryFacts,
  sendInformedRecipient,
} from "@/lib/information-agent/autopilot-facts";
import { evaluateAutopilotCandidate } from "@/lib/information-agent/autopilot-rules";

const EMAIL = "me.dupont@cabinet-dupont.example.test";
const SALE_ID = "11111111-1111-4111-8111-111111111111";

/** 60 relevés de la même adresse sur d'autres ventes. */
function otherSales() {
  return Array.from({ length: 60 }, (_, n) => ({
    normalized_email: EMAIL,
    scope_sale_id: `other-sale-${n}`,
    observed_at: "2026-01-01T08:00:00Z",
    source_kind: "agent_search",
    metadata: {},
  }));
}

beforeEach(() => {
  db.contacts = otherSales();
  db.rpc = {
    information_agent_first_collected_at: { data: "2025-12-01T08:00:00Z", error: null },
    information_agent_known_first_collections: { data: {}, error: null },
  };
  db.rpcCalls = [];
  db.cases = [];
  db.missions = [];
});

describe("faits du registre pour une vente : lus sur la vente, avant la limite", () => {
  it("avocat très actif : la date de relevé de la vente courante n'est jamais coupée", async () => {
    db.contacts.push({
      normalized_email: EMAIL,
      scope_sale_id: SALE_ID,
      observed_at: "2026-11-10T08:00:00Z",
      source_kind: "sale_listing",
      metadata: {},
    });
    const facts = await loadAutopilotRegistryFacts(EMAIL, SALE_ID);
    expect(facts).toEqual({
      // Première collecte connue de l'adresse (article 14) : celle de la base, pas celle des lignes du registre.
      firstRecordedAt: "2025-12-01T08:00:00Z",
      observedAt: "2026-11-10T08:00:00Z",
      // Origines de cette vente seulement : les recherches sur d'autres ventes ne comptent pas.
      originKinds: ["sale_listing"],
      licitorDecoded: false,
    });
  });

  it.each([
    ["licitor_cloudflare_decoded", true],
    ["avoventes_script_decoded", false],
  ])("canal %s : réglage Licitor applicable = %s", async (channel, licitorDecoded) => {
    db.contacts.push({
      normalized_email: EMAIL,
      scope_sale_id: SALE_ID,
      observed_at: "2026-11-10T08:00:00Z",
      source_kind: "sale_listing",
      metadata: { observation_channel: channel },
    });
    expect(await loadAutopilotRegistryFacts(EMAIL, SALE_ID)).toMatchObject({
      originKinds: ["sale_listing"],
      licitorDecoded,
    });
  });

  it("adresse que son annonce ne donne plus : ni date de relevé ni origine, donc aucun envoi", async () => {
    db.contacts.push({
      normalized_email: EMAIL,
      scope_sale_id: SALE_ID,
      observed_at: "2026-11-10T08:00:00Z",
      source_kind: "sale_listing",
      metadata: { observation_channel: "licitor_cloudflare_decoded_superseded" },
    });
    expect(await loadAutopilotRegistryFacts(EMAIL, SALE_ID)).toMatchObject({
      observedAt: null,
      originKinds: [],
      licitorDecoded: false,
    });
  });

  it("première collecte demandée pour l'adresse et la vente courante ; inconnue : nulle", async () => {
    db.rpc.information_agent_first_collected_at = { data: null, error: null };
    expect((await loadAutopilotRegistryFacts(EMAIL, SALE_ID)).firstRecordedAt).toBeNull();
    expect(db.rpcCalls).toEqual([
      ["information_agent_first_collected_at", { p_email: EMAIL, p_sale_id: SALE_ID }],
    ]);
  });

  it("première collecte illisible : la lecture échoue, aucun envoi", async () => {
    db.rpc.information_agent_first_collected_at = { data: null, error: new Error("indisponible") };
    await expect(loadAutopilotRegistryFacts(EMAIL, SALE_ID)).rejects.toThrow("indisponible");
  });

  it("sans date de relevé pour la vente, le pilote refuse toujours (address_stale)", async () => {
    db.contacts.push({
      normalized_email: EMAIL,
      scope_sale_id: SALE_ID,
      observed_at: null,
      source_kind: "sale_listing",
      metadata: {},
    });
    const facts = await loadAutopilotRegistryFacts(EMAIL, SALE_ID);
    expect(facts.observedAt).toBeNull();
    expect(
      evaluateAutopilotCandidate(
        {
          sourceKind: "sale_listing",
          recipientType: "lawyer",
          selectedUnambiguously: true,
          identityComplete: true,
          addressHygieneIssue: null,
          consumerDomain: false,
          namedProfessional: false,
          licitorDecoded: false,
          addressObservedAt: facts.observedAt,
          mailDomain: "ok",
          saleDate: "2026-12-20T10:00:00Z",
          hasUnpublishedGap: true,
          humanDraftExists: false,
          identityExcluded: false,
          contactFirstRecordedAt: facts.firstRecordedAt,
          alreadyInformed: true,
          lastReplyAt: null,
          lastLongPauseReplyAt: null,
          silentSendsInSixMonths: 0,
          lastSilenceAfterSilenceAt: null,
          lastSendAt: null,
        },
        {
          allowLicitorDecoded: false,
          allowSearchedAddresses: false,
          recipientTypes: ["lawyer"],
          art14MaxAgeDays: 30,
        },
        new Date("2026-11-14T09:30:00Z"),
      ),
    ).toEqual({ ok: false, code: "address_stale" });
  });
});

describe("lectures groupées du tri de la file : même définition que les lectures par candidat", () => {
  const OTHER = "me.martin@cabinet-martin.example.test";
  const NOW = new Date("2026-11-14T09:30:00Z");

  it("première collecte : une demande pour toute la page, chaque adresse avec sa vente", async () => {
    db.rpc.information_agent_known_first_collections = {
      data: { [EMAIL]: "2026-01-10T08:00:00Z" },
      error: null,
    };
    const first = await loadAutopilotFirstRecordedAt([
      { email: EMAIL, saleId: SALE_ID },
      { email: OTHER, saleId: "22222222-2222-4222-8222-222222222222" },
    ]);
    // Date inconnue : absente, l'examen décide.
    expect(first).toEqual(new Map([[EMAIL, "2026-01-10T08:00:00Z"]]));
    expect(db.rpcCalls).toEqual([
      [
        "information_agent_known_first_collections",
        {
          p_emails: [EMAIL, OTHER],
          p_sale_ids: [SALE_ID, "22222222-2222-4222-8222-222222222222"],
        },
      ],
    ]);
  });

  it.each([
    ["erreur de lecture", { data: null, error: { message: "indisponible" } }],
    ["réponse vide", { data: null, error: null }],
    ["liste au lieu d'un objet", { data: [], error: null }],
    ["date illisible", { data: { [EMAIL]: 3 }, error: null }],
  ])("première collecte, %s : la lecture échoue, rien n'est supposé", async (_label, answer) => {
    db.rpc.information_agent_known_first_collections = answer;
    await expect(
      loadAutopilotFirstRecordedAt([{ email: EMAIL, saleId: SALE_ID }]),
    ).rejects.toBeTruthy();
  });

  it("déjà informé : même réponse que l'historique de chaque destinataire", async () => {
    db.cases = [
      {
        normalized_recipient_email: EMAIL,
        sent_at: "2026-10-01T08:00:00Z",
        replied_at: null,
        delivery_status: "delivered",
      },
      { normalized_recipient_email: OTHER, sent_at: null, replied_at: null },
    ];
    db.missions = [
      {
        recipient_identity_keys: ["lawyer|bordeaux|martin paul"],
        recipient_email: "me.martin@cabinet-martin.example.test",
        sent_at: "2026-09-01T08:00:00Z",
        replied_at: null,
        delivery_status: "delivered",
      },
      { recipient_identity_keys: ["lawyer|bordeaux|durand luc"], sent_at: null, replied_at: null },
    ];
    const recipients = [
      { email: EMAIL, identityKeys: ["lawyer|bordeaux|dupont jean"] },
      { email: OTHER, identityKeys: ["lawyer|bordeaux|durand luc"] },
      { email: "autre@cabinet-martin.example.test", identityKeys: ["lawyer|bordeaux|martin paul"] },
    ];
    const informed = await loadAutopilotAlreadyInformed(recipients);
    expect(informed).toEqual([true, false, true]);
    for (const [index, recipient] of recipients.entries()) {
      const history = await loadAutopilotHistoryFacts(
        recipient.email,
        { identityKeys: recipient.identityKeys, firmDomain: null },
        NOW,
      );
      expect(history.alreadyInformed).toBe(informed?.[index]);
    }
  });

  it("silences : un envoi compte une fois, qu'il soit lu par son dossier, par sa mission ou par les deux", async () => {
    const KEY = "lawyer|bordeaux|dupont jean";
    const envoi = (n: number, over: Record<string, unknown> = {}, mission = {}) => {
      const sent = { sent_at: `2026-10-0${n}T08:00:00Z`, replied_at: null, ...over };
      db.cases.push({ id: `case-${n}`, normalized_recipient_email: EMAIL, ...sent });
      db.missions.push({
        id: `mission-${n}`,
        case_id: `case-${n}`,
        recipient_identity_keys: [KEY],
        ...sent,
        ...mission,
      });
    };
    const silences = async () =>
      (await loadAutopilotHistoryFacts(EMAIL, { identityKeys: [KEY], firmDomain: null }, NOW))
        .silentSendsInSixMonths;
    db.cases = [];
    db.missions = [];

    envoi(1);
    expect(await silences()).toBe(1);
    // Deux envois distincts restent deux silences : la règle ne change pas.
    envoi(2);
    expect(await silences()).toBe(2);
    // Réponse portée par le dossier seul : la ligne de la mission n'est plus un silence.
    envoi(3, { replied_at: "2026-10-05T08:00:00Z" }, { replied_at: null });
    expect(await silences()).toBe(2);
    // Mission sans dossier : un envoi à elle seule.
    db.missions.push({
      id: "mission-4",
      case_id: null,
      recipient_identity_keys: [KEY],
      sent_at: "2026-10-04T08:00:00Z",
      replied_at: null,
    });
    expect(await silences()).toBe(3);
    // Plus de six mois : hors du compte.
    envoi(5, { sent_at: "2026-01-05T08:00:00Z" });
    expect(await silences()).toBe(3);
  });

  it("déjà informé : un envoi en rebond n'informe personne, une plainte suppose un message remis", async () => {
    // `delivery_status` : alias de `metadata->delivery->>status` dans la lecture (base simulée : colonne directe).
    db.cases = [
      {
        id: "case-1",
        normalized_recipient_email: EMAIL,
        sent_at: "2026-10-01T08:00:00Z",
        replied_at: null,
        delivery_status: "bounced",
      },
      {
        id: "case-2",
        normalized_recipient_email: OTHER,
        sent_at: "2026-10-01T08:00:00Z",
        replied_at: null,
        delivery_status: "complained",
      },
    ];
    db.missions = [
      {
        id: "mission-3",
        case_id: "case-3",
        recipient_identity_keys: ["lawyer|bordeaux|dupont jean"],
        sent_at: "2026-09-01T08:00:00Z",
        replied_at: null,
        delivery_status: "bounced_temporary",
      },
    ];
    const recipients = [
      { email: EMAIL, identityKeys: ["lawyer|bordeaux|dupont jean"] },
      { email: OTHER, identityKeys: [] },
    ];
    const informed = await loadAutopilotAlreadyInformed(recipients);
    expect(informed).toEqual([false, true]);
    for (const [index, recipient] of recipients.entries()) {
      const history = await loadAutopilotHistoryFacts(
        recipient.email,
        { identityKeys: recipient.identityKeys, firmDomain: null },
        NOW,
      );
      expect(history.alreadyInformed).toBe(informed?.[index]);
    }
    // Les pauses comptent toujours tous les envois, rebonds compris.
    const bounced = await loadAutopilotHistoryFacts(
      EMAIL,
      { identityKeys: ["lawyer|bordeaux|dupont jean"], firmDomain: null },
      NOW,
    );
    expect(bounced).toMatchObject({
      silentSendsInSixMonths: 2,
      lastSendAt: "2026-10-01T08:00:00.000Z",
    });
    // Un envoi en rebond ne lève donc plus la règle de l'article 14 pour une adresse relevée il y a longtemps.
    expect(sendInformedRecipient("bounced")).toBe(false);
    expect(sendInformedRecipient("bounced_temporary")).toBe(false);
    expect(sendInformedRecipient("complained")).toBe(true);
    expect(sendInformedRecipient(null)).toBe(false);
  });

  it("déjà informé veut dire remis : sans état de remise, personne n'est informé", async () => {
    db.cases = [
      { normalized_recipient_email: EMAIL, sent_at: "2026-10-01T08:00:00Z", replied_at: null },
      {
        normalized_recipient_email: OTHER,
        sent_at: "2026-10-01T08:00:00Z",
        replied_at: null,
        delivery_status: "failed",
      },
    ];
    db.missions = [];
    const recipients = [
      { email: EMAIL, identityKeys: [] },
      { email: OTHER, identityKeys: [] },
    ];
    expect(await loadAutopilotAlreadyInformed(recipients)).toEqual([false, false]);
    for (const recipient of recipients) {
      const history = await loadAutopilotHistoryFacts(
        recipient.email,
        { identityKeys: recipient.identityKeys, firmDomain: null },
        NOW,
      );
      expect(history.alreadyInformed).toBe(false);
      // L'envoi compte quand même pour les pauses.
      expect(history.lastSendAt).toBe("2026-10-01T08:00:00.000Z");
    }
    expect(sendInformedRecipient("delivered")).toBe(true);
    expect(sendInformedRecipient("failed")).toBe(false);
    expect(sendInformedRecipient(undefined)).toBe(false);
  });

  it("chemin par identité : un envoi remis à une adresse de test ou interne n'informe pas l'avocat", async () => {
    db.cases = [];
    const keys = ["lawyer|bordeaux|dupont jean"];
    for (const recipientEmail of [
      "delivered@resend.dev",
      "delivered+1@resend.dev",
      "essai@immojudis.com",
    ]) {
      db.missions = [
        {
          recipient_identity_keys: keys,
          recipient_email: recipientEmail,
          sent_at: "2026-10-01T08:00:00Z",
          replied_at: null,
          delivery_status: "delivered",
        },
      ];
      expect(await loadAutopilotAlreadyInformed([{ email: EMAIL, identityKeys: keys }])).toEqual([
        false,
      ]);
      expect(
        (await loadAutopilotHistoryFacts(EMAIL, { identityKeys: keys, firmDomain: null }, NOW))
          .alreadyInformed,
      ).toBe(false);
    }
    // Un sous-domaine du domaine interne n'est pas interne (même comparaison exacte qu'en base).
    db.missions[0]!.recipient_email = "me.dupont@cabinet.immojudis.com.example";
    expect(await loadAutopilotAlreadyInformed([{ email: EMAIL, identityKeys: keys }])).toEqual([
      true,
    ]);
  });

  it("collègue du même domaine : son envoi remis compte pour les pauses, mais n'informe que lui", async () => {
    const keys = ["structure|domain|dupont-avocats.fr"];
    db.cases = [];
    db.missions = [
      {
        recipient_identity_keys: keys,
        recipient_email: "contact@dupont-avocats.fr",
        sent_at: "2026-10-01T08:00:00Z",
        replied_at: "2026-10-02T08:00:00Z",
        delivery_status: "delivered",
      },
    ];
    expect(
      await loadAutopilotHistoryFacts(
        "marie@dupont-avocats.fr",
        { identityKeys: keys, firmDomain: null },
        NOW,
      ),
    ).toMatchObject({
      alreadyInformed: false,
      lastReplyAt: "2026-10-02T08:00:00.000Z",
    });
  });

  describe("cabinet connu par son seul domaine : pauses partagées, « déjà informé » propre à chacun", () => {
    const sent = { sent_at: "2026-10-01T08:00:00Z", replied_at: "2026-10-02T08:00:00Z" };
    const jean = {
      email: "jean@dupont-avocats.fr",
      keys: { identityKeys: ["lawyer|bordeaux|dupont jean"], firmDomain: null },
    };
    const firm = {
      email: "contact@dupont-avocats.fr",
      keys: {
        identityKeys: ["structure|domain|dupont-avocats.fr"],
        firmDomain: "dupont-avocats.fr",
      },
    };
    const box = {
      email: "accueil@dupont-avocats.fr",
      keys: { identityKeys: ["structure|domain|dupont-avocats.fr"], firmDomain: null },
    };
    const sendTo = (recipient: { email: string; keys: { identityKeys: string[] } }) => {
      db.cases = [
        {
          ...sent,
          id: "case",
          normalized_recipient_email: recipient.email,
          delivery_status: "delivered",
        },
      ];
      db.missions = [
        {
          ...sent,
          id: "mission",
          case_id: "case",
          recipient_email: recipient.email,
          recipient_identity_keys: recipient.keys.identityKeys,
          delivery_status: "delivered",
        },
      ];
    };

    it.each([
      ["Jean Dupont puis SELARL Dupont", jean, firm],
      ["SELARL Dupont puis Jean Dupont", firm, jean],
      ["Jean Dupont puis boîte sans nom", jean, box],
      ["boîte sans nom puis Jean Dupont", box, jean],
    ])("%s", async (_label, first, second) => {
      sendTo(first);
      expect(await loadAutopilotHistoryFacts(second.email, second.keys, NOW)).toMatchObject({
        alreadyInformed: false,
        lastSendAt: "2026-10-01T08:00:00.000Z",
        lastReplyAt: "2026-10-02T08:00:00.000Z",
      });
    });

    it("seule la valeur inscrite sur la demande ramène la pause, dossier supprimé ou non", async () => {
      sendTo(jean);
      const history = () => loadAutopilotHistoryFacts(firm.email, firm.keys, NOW);
      const lastReplyAt = "2026-10-02T08:00:00.000Z";
      expect(await history()).toMatchObject({ lastReplyAt, lastLongPauseReplyAt: lastReplyAt });
      db.missions[0]!.reply_pause_days = "7";
      expect(await history()).toMatchObject({ lastReplyAt, lastLongPauseReplyAt: null });
      db.missions[0]!.reply_pause_days = "90";
      db.cases = [];
      Object.assign(db.missions[0]!, { case_id: null, sale_id: null });
      expect(await history()).toMatchObject({ lastReplyAt, lastLongPauseReplyAt: lastReplyAt });
    });

    it("dossier sans demande lisible : il compte aussi pour la boîte du cabinet", async () => {
      sendTo(jean);
      db.missions = [];
      expect((await loadAutopilotHistoryFacts(box.email, box.keys, NOW)).lastSendAt).toBe(
        "2026-10-01T08:00:00.000Z",
      );
    });

    it("silence : le dossier et sa demande comptent une seule fois", async () => {
      sendTo(jean);
      db.cases[0]!.replied_at = null;
      db.missions[0]!.replied_at = null;
      expect(
        (await loadAutopilotHistoryFacts(firm.email, firm.keys, NOW)).silentSendsInSixMonths,
      ).toBe(1);
    });

    it("deux confrères nommés en entier au même domaine : chacun garde son rythme", async () => {
      sendTo(jean);
      const paul = { identityKeys: ["lawyer|bordeaux|durand paul"], firmDomain: null };
      expect(await loadAutopilotHistoryFacts("paul@dupont-avocats.fr", paul, NOW)).toMatchObject({
        lastSendAt: null,
        lastReplyAt: null,
        lastLongPauseReplyAt: null,
      });
    });
  });

  it("déjà informé, lecture pleine : aucune réponse (personne n'est dit jamais informé)", async () => {
    db.cases = Array.from({ length: 500 }, () => ({
      normalized_recipient_email: OTHER,
      sent_at: "2026-10-01T08:00:00Z",
    }));
    expect(
      await loadAutopilotAlreadyInformed([
        { email: EMAIL, identityKeys: ["lawyer|bordeaux|dupont jean"] },
        { email: OTHER, identityKeys: [] },
      ]),
    ).toBeNull();
  });
});
