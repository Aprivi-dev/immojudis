import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Rythme des demandes à un cabinet, lu par le délai de 30 jours et par la garde du pilote juste avant l'envoi. Base simulée
 * en mémoire : les filtres s'appliquent aux lignes comme en base.
 */
type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]> }));

vi.mock("@/integrations/supabase/client.server", () => {
  const listOf = (row: Row, column: string) => (row[column] ?? []) as unknown[];
  const likeRegExp = (pattern: string, flags: string) =>
    new RegExp(
      `^${pattern.replace(/\\(.)|[.*+?^${}()|[\]]|%|_/g, (match, escaped?: string) =>
        escaped ? `\\${escaped}` : match === "%" ? ".*" : match === "_" ? "." : `\\${match}`,
      )}$`,
      flags,
    );
  class Query {
    private filters: Array<(row: Row) => boolean> = [];
    constructor(private readonly table: string) {}
    private keep(filter: (row: Row) => boolean) {
      this.filters.push(filter);
      return this;
    }
    select() {
      return this;
    }
    order() {
      return this;
    }
    limit() {
      return this;
    }
    eq(column: string, value: unknown) {
      return this.keep((row) => row[column] === value);
    }
    neq(column: string, value: unknown) {
      return this.keep((row) => row[column] !== value);
    }
    in(column: string, values: unknown[]) {
      return this.keep((row) => values.includes(row[column]));
    }
    not(column: string) {
      return this.keep((row) => (row[column] ?? null) !== null);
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
      const data = (db.tables[this.table] ?? []).filter((row) =>
        this.filters.every((filter) => filter(row)),
      );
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

const cooldown = (to: Recipient) =>
  assertInformationAgentRecipientCooldown({
    email: to.email,
    identityKeys: to.identityKeys,
    firmDomain: to.firmDomain,
    now: NOW,
  });
const guard = (to: Recipient) =>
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
    now: NOW,
  });

beforeEach(() => {
  db.tables = {};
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
      "metadata->>send_outcome": outcome,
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
