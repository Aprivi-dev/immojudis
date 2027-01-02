import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Rythme des demandes à un cabinet, lu par le délai de 30 jours et par la garde du pilote juste avant l'envoi. Base simulée
 * en mémoire : les filtres s'appliquent aux lignes comme en base.
 */
type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, failing: "" }));

vi.mock("@/integrations/supabase/client.server", () => {
  const listOf = (row: Row, column: string) => (row[column] ?? []) as unknown[];
  /** Colonne ou chemin JSON (`metadata->>cle` rend du texte), comme en base. */
  const read = (row: Row, path: string) => {
    const value = path.split(/->>?/).reduce<unknown>((at, key) => (at as Row)?.[key], row) ?? null;
    return path.includes("->>") && value !== null ? String(value) : value;
  };
  const likeRegExp = (pattern: string, flags: string) =>
    new RegExp(
      `^${pattern.replace(/\\(.)|[.*+?^${}()|[\]]|%|_/g, (match, escaped?: string) =>
        escaped ? `\\${escaped}` : match === "%" ? ".*" : match === "_" ? "." : `\\${match}`,
      )}$`,
      flags,
    );
  class Query {
    private filters: Array<(row: Row) => boolean> = [];
    private columns = "*";
    private patch: Row | null = null;
    constructor(private readonly table: string) {}
    private keep(filter: (row: Row) => boolean) {
      this.filters.push(filter);
      return this;
    }
    select(columns: string) {
      this.columns = columns;
      return this;
    }
    update(patch: Row) {
      this.patch = patch;
      return this;
    }
    order() {
      return this;
    }
    limit() {
      return this;
    }
    eq(column: string, value: unknown) {
      return this.keep((row) => read(row, column) === value);
    }
    neq(column: string, value: unknown) {
      return this.keep((row) => read(row, column) !== value);
    }
    in(column: string, values: unknown[]) {
      return this.keep((row) => values.includes(row[column]));
    }
    not(column: string) {
      return this.keep((row) => (row[column] ?? null) !== null);
    }
    lte(column: string, value: string) {
      return this.keep((row) => String(row[column]) <= value);
    }
    gte(column: string, value: string) {
      return this.keep((row) => String(row[column]) >= value);
    }
    like(column: string, pattern: string) {
      return this.keep((row) => likeRegExp(pattern, "").test(String(row[column])));
    }
    ilike(column: string, pattern: string) {
      return this.keep((row) => likeRegExp(pattern, "i").test(String(row[column])));
    }
    overlaps(column: string, values: unknown[]) {
      return this.keep((row) => listOf(row, column).some((value) => values.includes(value)));
    }
    contains(column: string, values: unknown[]) {
      return this.keep((row) => values.every((value) => listOf(row, column).includes(value)));
    }
    containedBy(column: string, values: unknown[]) {
      return this.keep((row) => listOf(row, column).every((value) => values.includes(value)));
    }
    then(resolve: (value: { data: Row[]; error: null }) => unknown) {
      if (db.failing === this.table) {
        return Promise.resolve({ data: null, error: new Error("lecture impossible") }).then(
          resolve as never,
        );
      }
      const rows = (db.tables[this.table] ?? []).filter((row) =>
        this.filters.every((filter) => filter(row)),
      );
      if (this.patch) for (const row of rows) Object.assign(row, this.patch);
      const aliases = this.columns.split(",").flatMap((column) => {
        const [alias, path] = column.split(":");
        return path ? [[alias, path] as const] : [];
      });
      const data = rows.map((row) => ({
        ...row,
        ...Object.fromEntries(aliases.map(([alias, path]) => [alias, read(row, path)])),
      }));
      return Promise.resolve({ data, error: null }).then(resolve);
    }
  }
  return { supabaseAdmin: { from: (table: string) => new Query(table), rpc: vi.fn() } };
});
vi.mock("@/lib/information-agent/autopilot-settings", () => ({
  loadAutopilotSettings: async () => ({
    mode: "live",
    allowLicitorDecoded: false,
    allowSearchedAddresses: false,
    recipientTypes: ["lawyer", "notary"],
    art14RuleEnabled: true,
    art14MaxAgeDays: 30,
  }),
  loadExcludedIdentityKeys: async () => new Set<string>(),
}));
vi.mock("@/lib/information-agent/autopilot-facts", async (original) => ({
  ...(await original<typeof import("@/lib/information-agent/autopilot-facts")>()),
  loadAutopilotRegistryFacts: async () => ({
    firstRecordedAt: "2026-10-25T10:00:00Z",
    observedAt: "2026-10-25T10:00:00Z",
    originKinds: ["sale_listing"],
    licitorDecoded: false,
  }),
}));

import { assertAutopilotSendAllowed } from "@/lib/information-agent/autopilot-send-guard";
import {
  draftedRecipientOppositionKeys,
  recipientOppositionKeys,
} from "@/lib/information-agent/opposition-keys";
import { recordReplyPause } from "@/lib/information-agent/reply-pause";
import { reviewReceivedReply } from "@/lib/information-agent-inbound/reception-review";
import { assertInformationAgentRecipientCooldown } from "@/lib/information-agent/recipient-cooldown";

const NOW = new Date("2026-11-03T09:30:00Z");
const recipient = (role: string, name: string | null, email: string) => ({
  role,
  email,
  ...recipientOppositionKeys({ role, name, email, place: { bar: "Bordeaux", city: "Bordeaux" } }),
});
type Recipient = ReturnType<typeof recipient>;

const jean = recipient("lawyer", "Maître Jean Dupont", "jean@dupont-avocats.fr");
const paul = recipient("lawyer", "Maître Paul Durand", "paul@dupont-avocats.fr");
const firm = recipient("lawyer", "SELARL Dupont", "marie@dupont-avocats.fr");
const box = recipient("lawyer", null, "contact@dupont-avocats.fr");
const notary = recipient("notary", "Maître Anne Fictive", "anne@etude-fictive.fr");
const notaryBox = recipient("notary", null, "etude@etude-fictive.fr");
const organizer = recipient("organizer", "Claire Fictive", "claire@ventes-fictives.fr");
const organizerBox = recipient("organizer", null, "contact@ventes-fictives.fr");

/** Demande déjà envoyée, et répondue, à ce destinataire. */
function solicited({ email, identityKeys }: Recipient) {
  const dates = { sent_at: "2026-10-20T08:00:00Z", replied_at: "2026-10-21T08:00:00Z" };
  db.tables = {
    information_agent_missions: [
      {
        ...dates,
        id: "mission",
        case_id: "case",
        status: "replied",
        approved_at: "2026-10-20T08:00:00.000Z",
        recipient_email: email,
        recipient_identity_keys: identityKeys,
      },
    ],
    information_agent_cases: [{ ...dates, id: "case", normalized_recipient_email: email }],
  };
}

const cooldown = (
  to: Recipient,
  {
    saleId = "sale-1",
    now = NOW,
    ...rest
  }: Partial<Parameters<typeof assertInformationAgentRecipientCooldown>[0]> = {},
) =>
  assertInformationAgentRecipientCooldown({
    ...rest,
    saleId,
    email: to.email,
    identityKeys: to.identityKeys,
    firmDomain: to.firmDomain,
    now,
  });
const guard = (to: Recipient, now = NOW) =>
  assertAutopilotSendAllowed({
    saleId: "sale-1",
    email: to.email,
    identityKeys: to.identityKeys,
    firmDomain: to.firmDomain,
    recipientKind: to.role === "lawyer" ? "source_lawyer" : "source_contact",
    questionAudience: to.role,
    roleAudience: to.role === "lawyer" ? "lawyer" : "notary",
    serviceContact: true,
    addressOriginKind: "sale_listing",
    now,
  });

beforeEach(() => {
  db.tables = {};
  db.failing = "";
});

describe("un cabinet connu par son seul domaine partage le rythme de tout le domaine", () => {
  it.each([
    ["personne nommée puis cabinet", jean, firm],
    ["cabinet puis personne nommée", firm, jean],
    ["personne nommée puis boîte sans nom", jean, box],
    ["boîte sans nom puis personne nommée", box, jean],
    ["notaire nommé puis boîte de l'étude", notary, notaryBox],
    ["boîte de l'étude puis notaire nommé", notaryBox, notary],
    ["personne nommée puis boîte de l'organisateur", organizer, organizerBox],
    ["boîte de l'organisateur puis personne nommée", organizerBox, organizer],
  ])("%s : délai de 30 jours", async (_label, first, second) => {
    await expect(cooldown(second)).resolves.toBeUndefined();
    solicited(first);
    await expect(cooldown(second)).rejects.toThrow("déjà été sollicité le 20/10/2026");
  });

  it.each([
    ["personne nommée puis cabinet", jean, firm],
    ["cabinet puis personne nommée", firm, jean],
    ["notaire nommé puis boîte de l'étude", notary, notaryBox],
    ["boîte de l'étude puis notaire nommé", notaryBox, notary],
  ])("%s : pause après réponse, à la garde du pilote", async (_label, first, second) => {
    await expect(guard(second)).resolves.toBeUndefined();
    solicited(first);
    await expect(guard(second)).rejects.toMatchObject({ refusal: "reply_pause" });
  });

  it.each([
    ["renvoi interrompu d'un envoi « à vérifier »", "unverified", true],
    ["brouillon jamais envoyé", null, false],
  ])("%s, en brouillon : compté %s", async (_label, outcome, counted) => {
    solicited(jean);
    Object.assign(db.tables.information_agent_missions[0], {
      status: "draft",
      metadata: { send_outcome: outcome },
    });
    const check = expect(cooldown(jean));
    await (counted
      ? check.rejects.toThrow("déjà été sollicité le 20/10/2026")
      : check.resolves.toBeUndefined());
  });

  it("adresses saisies sans nom, vente d'un cabinet connu par un seul mot : tout le domaine, dans les deux sens", async () => {
    const entered = (email: string) => {
      const place = { bar: "Bordeaux", city: "Bordeaux" };
      const keys = draftedRecipientOppositionKeys(
        { role: null, name: null, place, email },
        { listed: null, proposedName: null, lawyerNames: ["SELARL Dupont"], enteredName: null },
      );
      return { role: "lawyer", email, ...keys };
    };
    solicited(entered("jean@dupont-avocats.fr"));
    await expect(cooldown(entered("marie@dupont-avocats.fr"))).rejects.toThrow("déjà été");
    await expect(cooldown(paul)).rejects.toThrow("déjà été");
    await expect(cooldown(entered("marie@gmail.com"))).resolves.toBeUndefined();
  });

  it("deux personnes nommées en entier au même domaine gardent chacune leur rythme", async () => {
    solicited(jean);
    await expect(cooldown(paul)).resolves.toBeUndefined();
    await expect(guard(paul)).resolves.toBeUndefined();
  });

  it("messagerie collective : le domaine ne fait partager aucun rythme", async () => {
    solicited(recipient("lawyer", null, "contact@avocatparis.org"));
    await expect(
      cooldown(recipient("lawyer", null, "accueil@avocatparis.org")),
    ).resolves.toBeUndefined();
  });
});

describe("délai après une réponse : 7 jours, autre vente, trois demandes par période", () => {
  const day = (date: string) => `2026-${date}T08:00:00.000Z`;
  type Exchange = {
    sent: string;
    replied?: string | null;
    sale?: string;
    announced?: boolean;
    body?: string;
    metadata?: Row;
    to?: Recipient;
  };
  /** Demandes déjà envoyées : réponse portée par le dossier seul, comme une réponse mise en relecture. */
  async function exchanges(...list: Exchange[]) {
    const rows = list.map((exchange, n) => ({
      to: jean,
      sale: `other-${n}`,
      replied: null,
      announced: true,
      body: "La surface est de 62 m².",
      metadata: { inbound_processing: { status: "completed" } },
      id: `${n}`,
      ...exchange,
    }));
    db.tables = {
      information_agent_missions: rows.map(({ id, to, sale, sent, replied }) => ({
        id: `mission-${id}`,
        case_id: `case-${id}`,
        sale_id: sale,
        status: replied ? "replied" : "sent",
        approved_at: day(sent),
        updated_at: day(sent),
        metadata: { delivery: { status: "delivered" } },
        sent_at: day(sent),
        replied_at: null,
        recipient_email: to.email,
        recipient_identity_keys: to.identityKeys,
      })),
      information_agent_cases: rows.map(({ id, to, sent, replied }) => ({
        id: `case-${id}`,
        normalized_recipient_email: to.email,
        sent_at: day(sent),
        replied_at: replied && day(replied),
        metadata: { delivery: { status: "delivered" } },
      })),
      information_agent_messages: rows.flatMap(({ id, announced, replied, body, metadata }) => [
        {
          case_id: `case-${id}`,
          direction: "outbound",
          message_kind: "initial",
          subject: "Vente : vérification",
          body_text: "Bonjour",
          metadata: announced ? { announced_reply_pause_days: 7 } : {},
        },
        ...(replied
          ? [
              {
                case_id: `case-${id}`,
                direction: "inbound",
                message_kind: "reply",
                received_at: day(replied),
                subject: "Re: Vente : vérification",
                body_text: body,
                metadata,
              },
            ]
          : []),
      ]),
    };
    db.tables.auction_sales = ["sale-1", "sale-2", ...rows.map(({ sale }) => sale)].map((id) => ({
      id,
      quality_flags: [],
    }));
    for (const { id } of rows) await recordReplyPause(`case-${id}`);
  }
  /** La vente passe : son dossier et ses messages sont supprimés, la demande reste sans eux. */
  const deleteSales = () => {
    for (const mission of db.tables.information_agent_missions) {
      const { reply_pause_days } = mission.metadata as Row;
      Object.assign(mission, {
        sale_id: null,
        case_id: null,
        metadata: {
          ...(reply_pause_days ? { reply_pause_days } : {}),
        },
      });
    }
    db.tables.information_agent_cases = [];
    db.tables.information_agent_messages = [];
  };

  it("compte 7 jours depuis la réponse, jamais depuis la demande", async () => {
    await exchanges({ sent: "10-20", replied: "10-27" });
    await expect(cooldown(jean, { now: new Date("2026-11-03T07:59:00Z") })).rejects.toThrow(
      "ou 7 jours après sa réponse, dans la limite de 3 demandes. Prochain envoi possible à partir du 03/11/2026.",
    );
    await expect(cooldown(jean)).resolves.toBeUndefined();
    await expect(guard(jean)).resolves.toBeUndefined();
  });

  it("vaut pour tout le cabinet, à la garde du pilote aussi", async () => {
    await exchanges({ sent: "10-20", replied: "10-26" });
    await expect(cooldown(firm)).resolves.toBeUndefined();
    await expect(guard(firm)).resolves.toBeUndefined();
  });

  it("même vente : 30 jours", async () => {
    await exchanges({ sent: "10-20", replied: "10-21", sale: "sale-1" });
    await expect(cooldown(jean)).rejects.toThrow("à partir du 19/11/2026");
    await expect(cooldown(jean, { saleId: "sale-2" })).resolves.toBeUndefined();
  });

  it("une seule demande sans réponse : 30 jours", async () => {
    await exchanges({ sent: "10-10", replied: "10-11" }, { sent: "10-20" });
    await expect(cooldown(jean)).rejects.toThrow("à partir du 19/11/2026");
  });

  it("plafond : trois demandes dans les 30 jours, même toutes répondues", async () => {
    const first = { sent: "10-06", replied: "10-07" };
    const second = { sent: "10-14", replied: "10-15" };
    const third = { sent: "10-22", replied: "10-23" };
    await exchanges(second, third);
    await expect(cooldown(jean)).resolves.toBeUndefined();
    await exchanges(first, second, third);
    await expect(cooldown(jean)).rejects.toThrow("à partir du 05/11/2026");
    await expect(
      cooldown(jean, { now: new Date("2026-11-05T08:01:00Z") }),
    ).resolves.toBeUndefined();
  });

  it.each<[string, Partial<Exchange>]>([
    ["demande qui n'annonçait pas le délai", { announced: false }],
    ["STOP", { body: "STOP" }],
    ["droit d'effacement", { body: "Je demande l'effacement de mes données." }],
    ["droit d'accès", { body: "Je souhaite exercer mon droit d’accès." }],
    ["droit de rectification", { body: "Je demande la rectification de nos coordonnées." }],
    ["mauvais destinataire", { body: "Mauvais destinataire, je ne suis pas ce dossier." }],
    [
      "demande de ne pas publier",
      { body: "Surface 62 m². Merci de ne pas publier cette réponse." },
    ],
    [
      "expéditeur non authentifié",
      {
        metadata: {
          inbound_processing: { status: "review", reason: "sender_authentication_failed" },
        },
      },
    ],
    [
      "opposition inscrite par un administrateur",
      { metadata: { admin_handled_action: "record_opposition" } },
    ],
    [
      "absence automatique seule",
      { metadata: { inbound_processing: { status: "ignored", reason: "auto_reply" } } },
    ],
  ])("%s : 30 jours, et pause longue du pilote", async (_label, change) => {
    await exchanges({ sent: "10-20", replied: "10-21", ...change });
    await expect(cooldown(jean)).rejects.toThrow("à partir du 19/11/2026");
    await expect(guard(jean)).rejects.toMatchObject({ refusal: "reply_pause" });
  });

  it("opposition possible : aucune demande avant la relecture, même après 90 jours, puis pause longue", async () => {
    const later = new Date("2027-02-02T09:30:00Z");
    const reply = (handled: Row) => ({
      sent: "10-20",
      replied: "10-21",
      metadata: {
        inbound_processing: { status: "review", reason: "possible_opposition" },
        ...handled,
      },
    });
    await exchanges(reply({}));
    await expect(cooldown(jean, { now: later })).rejects.toThrow("attend une relecture");
    await expect(cooldown(firm, { now: later })).rejects.toThrow("attend une relecture");
    const handled = { admin_handled_at: day("10-25"), admin_handled_action: "mark_handled" };
    await exchanges(reply(handled));
    await expect(cooldown(jean, { now: later })).resolves.toBeUndefined();
    await expect(guard(jean)).rejects.toMatchObject({ refusal: "reply_pause" });
    await expect(guard(jean, later)).resolves.toBeUndefined();
  });

  it("réponse en relecture ordinaire, sur l'accès au bien : elle ramène le délai", async () => {
    const reason = "candidate_or_attachment_review";
    await exchanges({
      sent: "10-20",
      replied: "10-21",
      body: "L'accès à la maison se fait par la cour. La copie du cahier est à notre étude.",
      metadata: { inbound_processing: { status: "review", reason } },
    });
    await expect(cooldown(jean)).resolves.toBeUndefined();
  });

  it("dépôt par le lien, sous l'adresse du destinataire : il ramène le délai", async () => {
    await exchanges({
      sent: "10-20",
      replied: "10-21",
      metadata: { channel: "portal", sender_matches_recipient: true },
    });
    await expect(cooldown(jean)).resolves.toBeUndefined();
  });

  it("une réponse à pause longue plus ancienne que 30 jours ferme l'exception, pour tous", async () => {
    const refusal = { sent: "09-01", replied: "09-02", body: "Non merci." };
    await exchanges(refusal, { sent: "10-20", replied: "10-21" });
    await expect(cooldown(jean)).rejects.toThrow("à partir du 19/11/2026");
    await expect(guard(jean)).rejects.toMatchObject({ refusal: "reply_pause" });
    await exchanges({ ...refusal, body: "Surface : 62 m²." }, { sent: "10-20", replied: "10-21" });
    await expect(cooldown(jean)).resolves.toBeUndefined();
  });

  it("une réponse récente à une demande plus ancienne que 30 jours fait repartir les 7 jours", async () => {
    await exchanges({ sent: "09-20", replied: "10-30" }, { sent: "10-10", replied: "10-11" });
    await expect(cooldown(jean)).rejects.toThrow("à partir du 06/11/2026");
  });

  it.each(["sale-1", "other-0"])("copie probable (%s) : 30 jours", async (copy) => {
    await exchanges({ sent: "10-20", replied: "10-21" });
    const sale = db.tables.auction_sales.find(({ id }) => id === copy)!;
    sale.quality_flags = ["probable_duplicate"];
    await expect(cooldown(jean)).rejects.toThrow("à partir du 19/11/2026");
  });

  it("deux envois simultanés pendant l'exception : le premier validé part, l'autre non", async () => {
    await exchanges({ sent: "10-20", replied: "10-21" });
    const approved = (id: string, time: string) => ({
      ...db.tables.information_agent_missions[0],
      id,
      sale_id: id,
      case_id: id,
      status: "approved",
      approved_at: time,
      replied_at: null,
      sent_at: null,
      metadata: {},
    });
    const [first, second] = ["2026-11-03T09:29:58.000Z", "2026-11-03T09:29:59.000Z"];
    db.tables.information_agent_missions.push(
      approved("sale-1", first),
      approved("sale-2", second),
    );
    const check = (id: string, approvedAt: string) =>
      cooldown(jean, { saleId: id, missionId: id, approvedAt });
    await expect(check("sale-1", first)).resolves.toBeUndefined();
    await expect(check("sale-2", second)).rejects.toThrow("déjà été sollicité le 03/11/2026");
  });

  describe("journal des envois", () => {
    const logged = (date: string, change: Row = {}) => ({
      id: `log-${date}`,
      template_key: "agent_request",
      mode: "autopilot",
      to_address: jean.email,
      created_at: day(date),
      ...change,
    });

    it("demande effacée avec sa vente : l'envoi du journal tient les 30 jours", async () => {
      db.tables.email_send_log = [logged("10-20")];
      await expect(cooldown(jean)).rejects.toThrow("à partir du 19/11/2026");
      // Cabinet connu par son seul domaine : tout le domaine ; confrère nommé : sa seule adresse.
      await expect(cooldown(box)).rejects.toThrow("à partir du 19/11/2026");
      await expect(cooldown(paul)).resolves.toBeUndefined();
    });

    it("envoi en plus des demandes connues : exception fermée, le plus récent fait foi", async () => {
      await exchanges({ sent: "10-20", replied: "10-21" });
      db.tables.email_send_log = [logged("10-20")];
      await expect(cooldown(jean)).resolves.toBeUndefined();
      db.tables.email_send_log.push(logged("10-24"));
      await expect(cooldown(jean)).rejects.toThrow("à partir du 23/11/2026");
    });

    it("essai, autre gabarit ou envoi ancien : sans effet", async () => {
      db.tables.email_send_log = [
        logged("10-20", { mode: "test" }),
        logged("10-21", { template_key: "alert" }),
        logged("09-20"),
      ];
      await expect(cooldown(jean)).resolves.toBeUndefined();
    });

    it("lecture impossible : aucun envoi", async () => {
      db.failing = "email_send_log";
      await expect(cooldown(jean)).rejects.toThrow("lecture impossible");
    });
  });

  it.each([
    ["vente toujours là", false],
    ["première vente supprimée entre-temps", true],
  ])("de bout en bout, signature d'avocat comprise : %s", async (_label, deleted) => {
    const body = [
      "Bonjour,",
      "La surface habitable est de 84 m², le bien est libre. Visite le 12 novembre à 14 h.",
      "Cordialement,",
      "Maître Jean Dupont\nAvocat au Barreau de Bordeaux\n1 rue de l'Exemple, 33000 Bordeaux\nContact : 05 56 00 00 00",
      "Ce message et toutes les pièces jointes sont confidentiels et établis à l'intention exclusive de leurs destinataires. Toute utilisation ou diffusion non autorisée est interdite. Si vous avez reçu ce message par erreur, merci de le détruire et d'en avertir l'expéditeur.",
      "Conformément au RGPD, vous disposez d'un droit d'accès, de rectification et d'opposition.",
    ].join("\n\n");
    const { unreadReason, readingReason } = reviewReceivedReply({
      subject: "Re: Vente : vérification",
      bodyText: body,
      receivedText: body,
      sender: "recipient",
      outsiderUnread: false,
      senderAuthentication: { status: "pass", dkim: "pass", dmarc: "pass" } as never,
    });
    expect([unreadReason, readingReason]).toEqual([null, "publication_wording"]);
    await exchanges({
      sent: "10-20",
      replied: "10-27",
      body,
      metadata: { inbound_processing: { status: "review", reason: readingReason } },
    });
    if (deleted) deleteSales();
    await expect(cooldown(jean, { now: new Date("2026-11-02T09:30:00Z") })).rejects.toThrow(
      "à partir du 03/11/2026",
    );
    await expect(cooldown(jean)).resolves.toBeUndefined();
    await expect(guard(jean)).resolves.toBeUndefined();
  });

  it("vente supprimée après un refus : 30 jours, et pause longue du pilote", async () => {
    await exchanges({ sent: "10-20", replied: "10-21", body: "Non merci." });
    deleteSales();
    await expect(cooldown(jean)).rejects.toThrow("à partir du 19/11/2026");
    await expect(guard(jean)).rejects.toMatchObject({ refusal: "reply_pause" });
  });

  it("chaque message reçu reclasse tout le dossier", async () => {
    await exchanges({ sent: "10-20", replied: "10-21" });
    const [mission] = db.tables.information_agent_missions;
    expect(mission).toMatchObject({
      metadata: { reply_pause_days: 7 },
      replied_at: day("10-21"),
    });
    db.tables.information_agent_messages.push({
      ...db.tables.information_agent_messages[1],
      body_text: "Non merci.",
      received_at: day("10-25"),
    });
    await recordReplyPause("case-0");
    expect(mission).toMatchObject({
      metadata: { reply_pause_days: 90 },
      replied_at: day("10-25"),
    });
  });
});

describe("deux demandes sans réponse : six mois à partir de la seconde", () => {
  const at = (days: number) => new Date(Date.parse("2026-01-05T09:30:00Z") + days * 86_400_000);
  const silence = (days: number, metadata: Row = {}) => ({
    id: `mission-${days}`,
    // Ventes supprimées : il ne reste que les demandes.
    case_id: null,
    sale_id: null,
    status: "sent",
    approved_at: at(days).toISOString(),
    sent_at: at(days).toISOString(),
    replied_at: null,
    recipient_email: jean.email,
    recipient_identity_keys: jean.identityKeys,
    metadata: { delivery: { status: "delivered" }, ...metadata },
  });

  it("jours 0 et 100 : fermé au jour 250, ouvert au jour 284", async () => {
    db.tables.information_agent_missions = [silence(0), silence(100, { follows_silence: true })];
    await expect(guard(jean, at(150))).rejects.toMatchObject({ refusal: "silence_pause" });
    await expect(guard(jean, at(250))).rejects.toMatchObject({ refusal: "silence_pause" });
    await expect(guard(jean, at(284))).resolves.toBeUndefined();
  });

  it("une réponse à la seconde lève cette pause", async () => {
    db.tables.information_agent_missions = [
      silence(0),
      {
        ...silence(100, { follows_silence: true, reply_pause_days: 7 }),
        replied_at: at(110).toISOString(),
      },
    ];
    await expect(guard(jean, at(150))).resolves.toBeUndefined();
  });

  it("une seule demande sans réponse : aucune pause", async () => {
    db.tables.information_agent_missions = [silence(0)];
    await expect(guard(jean, at(100))).resolves.toBeUndefined();
  });

  it("la première reçoit une réponse tardive : la marque de la seconde ne compte plus", async () => {
    const late = {
      ...silence(0, { reply_pause_days: 7 }),
      replied_at: at(110).toISOString(),
    };
    const second = silence(100, { follows_silence: true });
    db.tables.information_agent_missions = [late, second];
    await expect(guard(jean, at(150))).resolves.toBeUndefined();
    // Une autre demande encore muette avant la seconde : la pause tient.
    db.tables.information_agent_missions = [late, silence(40), second];
    await expect(guard(jean, at(250))).rejects.toMatchObject({ refusal: "silence_pause" });
    // La première, muette, supprimée avec sa vente : elle reste un silence.
    db.tables.information_agent_missions = [second];
    await expect(guard(jean, at(250))).rejects.toMatchObject({ refusal: "silence_pause" });
    // Réponse arrivée avant la seconde : ce n'est pas elle que la marque suivait.
    const early = { ...late, replied_at: at(60).toISOString() };
    db.tables.information_agent_missions = [early, second];
    await expect(guard(jean, at(250))).rejects.toMatchObject({ refusal: "silence_pause" });
  });

  it("deux demandes muettes, puis une absence automatique en file : la pause tient", async () => {
    db.tables.information_agent_missions = [
      silence(0),
      { ...silence(100, { follows_silence: true }), case_id: "case-100", updated_at: "1" },
    ];
    const message: Row = {
      case_id: "case-100",
      direction: "inbound",
      message_kind: "reply",
      subject: "Absence",
      body_text: "Je suis absent.",
      received_at: at(101).toISOString(),
      metadata: { inbound_processing: { status: "queued" } },
    };
    db.tables.information_agent_messages = [message];
    await recordReplyPause("case-100");
    await expect(guard(jean, at(150))).rejects.toMatchObject({ refusal: "silence_pause" });
    message.metadata = { inbound_processing: { status: "ignored", reason: "auto_reply" } };
    await recordReplyPause("case-100");
    await expect(guard(jean, at(150))).rejects.toMatchObject({ refusal: "silence_pause" });
    const [, second] = db.tables.information_agent_missions;
    expect(second).toMatchObject({ replied_at: null });
    expect(second!.metadata).not.toHaveProperty("reply_pause_days");
  });
});

describe("réponse arrivée après la suppression de la vente, sans dossier", () => {
  const unrouted = (change: Row = {}) => ({
    id: "unrouted-1",
    status: "pending",
    sender_email: jean.email,
    ...change,
  });

  it("aucun envoi à cette adresse tant qu'elle attend, puis l'envoi reprend", async () => {
    db.tables.information_agent_unrouted_messages = [unrouted()];
    await expect(cooldown(jean)).rejects.toThrow("sans dossier, attend une relecture");
    await expect(cooldown(paul)).resolves.toBeUndefined();
    db.tables.information_agent_unrouted_messages = [unrouted({ status: "handled" })];
    await expect(cooldown(jean)).resolves.toBeUndefined();
  });

  it("lecture impossible : aucun envoi", async () => {
    db.failing = "information_agent_unrouted_messages";
    await expect(cooldown(jean)).rejects.toThrow("lecture impossible");
  });
});
