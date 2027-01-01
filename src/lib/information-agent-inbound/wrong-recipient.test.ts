import { beforeEach, describe, expect, it, vi } from "vitest";

type JournalEvent = { kind: string; reason: string | null; caseId: unknown };

const db = vi.hoisted(() => ({
  missions: [] as Array<Record<string, unknown>>,
  /** Journal du pilote, rempli par les RPC comme en base. */
  events: [] as JournalEvent[],
  /** Types ouverts au pilote : la RPC rend ceux qu'elle retire. */
  openTypes: new Set<string>(),
  /** Clés exclues du pilote (clé primaire en base : sans doublon). */
  excluded: new Set<string>(),
  /** RPC en panne. */
  failing: null as string | null,
  rpcs: [] as Array<{ name: string; args: Record<string, unknown> }>,
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const CLOSE_SEARCHED = "close_information_agent_autopilot_searched_addresses";
  const JOURNAL_KINDS: Record<string, string> = {
    record_information_agent_autopilot_auto_stop: "auto_stop",
    suspend_information_agent_autopilot_recipient_type: "settings_changed",
    close_information_agent_autopilot_searched_addresses: "settings_changed",
  };
  return {
    supabaseAdmin: {
      from: (table: string) => {
        const filters: Array<(event: JournalEvent) => boolean> = [];
        const query = {
          select: () => query,
          in: (_column: string, kinds: string[]) => {
            filters.push((event) => kinds.includes(event.kind));
            return query;
          },
          eq: (column: string, value: unknown) => {
            const field = column === "details->>caseId" ? "caseId" : (column as keyof JournalEvent);
            filters.push((event) => event[field] === value);
            return query;
          },
          limit: async () => ({
            data:
              table === "information_agent_autopilot_events"
                ? db.events.filter((event) => filters.every((filter) => filter(event)))
                : db.missions.map((mission) => ({
                    recipient_kind: "source_lawyer",
                    recipient_email: "Contact@exemple-fictif.test",
                    ...mission,
                  })),
            error: null,
          }),
        };
        return query;
      },
      rpc: async (name: string, args: Record<string, unknown>) => {
        if (db.failing === name) return { error: new Error("lock timeout") };
        db.rpcs.push({ name, args });
        const kind =
          name === "record_information_agent_autopilot_event"
            ? String(args.p_kind)
            : JOURNAL_KINDS[name];
        if (kind) {
          db.events.push({
            kind,
            reason: (args.p_reason as string | undefined) ?? null,
            caseId: (args.p_details as { caseId?: unknown } | undefined)?.caseId ?? args.p_case_id,
          });
        }
        if (name === CLOSE_SEARCHED) return { data: true, error: null };
        if (name === "record_information_agent_autopilot_exclusions") {
          for (const key of args.p_identity_keys as string[]) db.excluded.add(key);
        }
        const removed = ((args.p_recipient_types as string[] | undefined) ?? []).filter((type) =>
          db.openTypes.delete(type),
        );
        return { data: removed, error: null };
      },
    },
  };
});

import { recipientAddressExclusionKey } from "@/lib/information-agent/opposition-keys";
import { informationAgentAudienceTemplate } from "@/lib/information-agent/recipient-templates";
import { DELIVERED, GMAIL_HEADER, OUTLOOK_HEADER, quoted, SENT } from "./delivered-message.fixture";
import { detectWrongRecipientSignal } from "./reply-intent";
import { cleanInboundBody } from "./text";
import {
  applyWrongRecipient,
  closeSearchedAddressesAfterBounce,
  stopAutopilotForUnverifiedWrongRecipient,
} from "./wrong-recipient";

beforeEach(() => {
  db.events = [];
  db.openTypes = new Set(["lawyer", "notary", "state_service"]);
  db.excluded = new Set();
  db.failing = null;
  db.missions = [];
  db.rpcs = [];
});

const EXCLUDE = "record_information_agent_autopilot_exclusions";
const EVENT = "record_information_agent_autopilot_event";
const STOP = "record_information_agent_autopilot_auto_stop";
const SUSPEND = "suspend_information_agent_autopilot_recipient_type";
const CLOSE_SEARCHED = "close_information_agent_autopilot_searched_addresses";
const ADDRESS_KEY = "address|contact@exemple-fictif.test";
const names = () => db.rpcs.map((call) => call.name);

describe("détection « ce n'est pas moi »", () => {
  it.each([
    "Bonjour, ce n'est pas moi qui suis en charge, vous vous trompez de destinataire.",
    "Je ne suis pas l'avocat poursuivant de ce dossier.",
    "Je ne suis pas l’avocat de cette vente.",
    "Erreur de destinataire, merci de vérifier.",
    "Mauvais destinataire.",
    "Je ne suis pas la bonne personne pour ce dossier.",
    "Je ne suis pas concerné par ce dossier.",
    "Nous ne sommes pas concernés par cette vente.",
    "Je ne suis pas concernée par ce bien.",
    "Cette vente ne me concerne pas.",
    "Bonjour, la vente ne nous concerne pas, merci de vérifier.",
    "Je vous informe que ce dossier ne nous concerne pas\n\nMe Fictel",
    "Ce bien ne me concerne pas ; voyez l'étude voisine.",
    "Je ne suis pas le notaire de cette vente.",
    "Je ne suis pas le commissaire de justice de ce dossier.",
    "Nous ne sommes pas l’étude chargée de cette vente.",
    "Nous ne sommes pas l'organisateur de cette vente.",
    "Nous ne sommes pas les gestionnaires de ce dossier.",
    "Je ne suis pas en charge de ce dossier.",
    "Nous ne sommes pas chargés de cette vente.",
    "Notre service ne gère pas cette vente.",
    "Notre étude ne s’occupe pas de ce dossier.",
    "I am not the right person for this.",
    "Wrong recipient, sorry.",
  ])("formule sans ambiguïté : %s", (text) => {
    expect(detectWrongRecipientSignal(text)).toBe("strong");
  });

  it.each([
    "Ce dossier est suivi par un autre cabinet.",
    "Je ne suis pas concernée.",
    "Je vous invite à contacter mon confrère.",
    "Ce n'est pas notre dossier.",
    "Cette vente ne me concerne pas directement mais je transmets.",
    "Ce n'est pas que cette vente ne me concerne pas.",
    "Je ne suis plus le notaire de cette vente, voyez mon confrère.",
  ])("vocabulaire voisin : le doute va en relecture humaine (%s)", (text) => {
    expect(detectWrongRecipientSignal(text)).toBe("possible");
  });

  it.each([
    "Bonjour, voici le cahier des conditions de vente. Cordialement.",
    "Oui, d'accord, pièces ci-jointes.",
    "La question ne nous concerne pas.",
    "Les visites ne nous concernent pas.",
    "La publicité de cette vente ne nous concerne pas.",
    "Nous ne sommes pas chargés des visites.",
    "Je ne suis pas le seul avocat de ce dossier.",
    "Ce n'est pas que cette vente ne nous concerne pas.",
    "Cette vente ne nous concerne pas directement, mais voici la surface.",
    "Nous ne sommes pas chargés de cette vente, mais le bien est libre.",
    "Notre étude ne gère pas cette vente seule.",
    "",
  ])("aucun signal : %j", (text) => {
    expect(detectWrongRecipientSignal(text)).toBeNull();
  });

  it("notre propre consigne citée ou recopiée ne déclenche rien", () => {
    const instruction = "Si cette vente ne vous concerne pas, répondez « mauvais destinataire ».";
    expect(JSON.stringify(informationAgentAudienceTemplate("other", false))).toContain(instruction);
    expect(DELIVERED).toContain("répondez « mauvais destinataire »");
    const withInstruction = (text: string) =>
      text.replace("Merci par avance.", () => `${instruction}\n\nMerci par avance.`);
    const sent = withInstruction(SENT);
    const delivered = withInstruction(DELIVERED);
    expect(delivered).toContain(instruction);
    for (const quote of [
      `${GMAIL_HEADER}\n\n${quoted(delivered)}`,
      `${OUTLOOK_HEADER}\n\n${quoted(delivered, "", 90)}`,
    ]) {
      const reply = `Bonjour, le bien est libre.\n\n${quote}`;
      // Notre message reconnu et retiré, ou inconnu et laissé à la coupe de l'historique cité.
      expect(detectWrongRecipientSignal(cleanInboundBody(reply, null, sent))).toBeNull();
      expect(detectWrongRecipientSignal(cleanInboundBody(reply, null))).toBeNull();
    }
    expect(detectWrongRecipientSignal(instruction)).toBeNull();
    expect(detectWrongRecipientSignal(`${instruction}\n\nMauvais destinataire.`)).toBe("strong");
  });

  it("ignore l'historique cité", () => {
    expect(
      detectWrongRecipientSignal(
        "Merci, voici les pièces.\n\n> Le 12/10, X a écrit :\n> ce n'est pas moi, mauvais destinataire",
      ),
    ).toBeNull();
  });
});

describe("applyWrongRecipient", () => {
  it("après un envoi du pilote : exclut l'identité, journalise et arrête le pilote (wrong_recipient)", async () => {
    db.missions = [
      {
        recipient_identity_keys: ["lawyer|bordeaux|dupont jean"],
        metadata: { trigger: "autopilot" },
      },
    ];

    const result = await applyWrongRecipient({ caseId: "case-1", source: "reply" });

    expect(result).toEqual({ stopped: true, suspendedTypes: [], excludedIdentities: 2 });
    // L'évènement qui marque le signalement comme traité s'écrit en dernier.
    expect(names()).toEqual([EXCLUDE, STOP, EVENT]);
    expect(db.rpcs[0].args).toMatchObject({
      p_identity_keys: ["lawyer|bordeaux|dupont jean", ADDRESS_KEY],
    });
    expect(db.rpcs[1].args).toMatchObject({ p_reason: "wrong_recipient" });
    expect(db.rpcs[2].args).toMatchObject({ p_kind: "wrong_recipient" });
    // L'adresse ne va que dans les exclusions, jamais dans le journal.
    expect(JSON.stringify(db.rpcs.slice(1))).not.toMatch(/@/);
  });

  it("après un envoi manuel : l'identité repasse en validation manuelle, le pilote n'est pas arrêté", async () => {
    db.missions = [{ recipient_identity_keys: ["lawyer|paris|martin anne"], metadata: {} }];

    const result = await applyWrongRecipient({ caseId: "case-2", source: "admin" });

    expect(result).toEqual({ stopped: false, suspendedTypes: [], excludedIdentities: 2 });
    expect(names()).toEqual([EXCLUDE, EVENT]);
  });

  it("rejeu après succès (webhook ou second clic) : rien n'est écrit de plus", async () => {
    db.missions = [
      {
        recipient_identity_keys: ["lawyer|bordeaux|dupont jean"],
        metadata: { trigger: "autopilot" },
      },
    ];
    await applyWrongRecipient({ caseId: "case-1", source: "reply" });
    const written = db.rpcs.length;

    const result = await applyWrongRecipient({ caseId: "case-1", source: "reply" });

    expect(result).toEqual({
      stopped: false,
      suspendedTypes: [],
      excludedIdentities: 0,
      alreadyApplied: true,
    });
    expect(db.rpcs).toHaveLength(written);
  });

  it.each([
    ["avocat", { trigger: "autopilot" }, "source_lawyer", STOP],
    [
      "service de l'État",
      { trigger: "autopilot", question_audience: "state_service" },
      "source_contact",
      SUSPEND,
    ],
  ])("%s, panne de l'arrêt puis rejeu : l'arrêt est fait", async (_label, metadata, kind, halt) => {
    db.missions = [{ recipient_kind: kind, recipient_identity_keys: [], metadata }];
    db.failing = halt;
    await expect(applyWrongRecipient({ caseId: "case-8", source: "reply" })).rejects.toThrow(
      "lock timeout",
    );
    expect(names()).toEqual([EXCLUDE]);

    db.failing = null;
    await applyWrongRecipient({ caseId: "case-8", source: "reply" });
    expect(names()).toEqual([EXCLUDE, EXCLUDE, halt, EVENT]);
  });

  it("panne du journal après l'arrêt : le rejeu finit le traitement sans arrêter une seconde fois", async () => {
    db.missions = [{ recipient_identity_keys: [], metadata: { trigger: "autopilot" } }];
    db.failing = EVENT;
    await expect(applyWrongRecipient({ caseId: "case-9", source: "reply" })).rejects.toThrow(
      "lock timeout",
    );
    db.failing = null;
    await applyWrongRecipient({ caseId: "case-9", source: "reply" });
    expect(names().filter((name) => name === STOP)).toHaveLength(1);
    expect(names().at(-1)).toBe(EVENT);
  });

  it("même adresse dans une autre ville : la clé d'adresse l'exclut, même si une personne est nommée", async () => {
    db.missions = [{ recipient_identity_keys: ["notary|lyon|blanc luc"], metadata: {} }];
    await applyWrongRecipient({ caseId: "case-10", source: "reply" });
    // Ce que la sélection et l'envoi cherchent pour la même adresse, sur une vente d'une autre ville.
    const looked = [
      "notary|villeurbanne|blanc luc",
      recipientAddressExclusionKey("contact@exemple-fictif.test"),
    ];
    const excluded = db.rpcs[0].args.p_identity_keys as string[];
    expect(looked.filter((key) => excluded.includes(key))).toEqual([ADDRESS_KEY]);
  });

  it("le bouton de l'administrateur journalise l'auteur et le motif, sans adresse", async () => {
    db.missions = [{ recipient_identity_keys: ["lawyer|paris|martin anne"], metadata: {} }];

    await applyWrongRecipient({
      caseId: "case-4",
      source: "admin",
      actorId: "admin-1",
      reason: "Réponse de avocat@cabinet.test : pas le bon dossier",
    });

    const event = db.rpcs.find((call) => call.name === "record_information_agent_autopilot_event");
    expect(event?.args.p_details).toMatchObject({ actorId: "admin-1", source: "admin" });
    expect(JSON.stringify(event?.args)).not.toContain("@");
  });

  it.each([
    ["sans aucune clé", []],
    ["avec la seule clé de sa structure", ["structure|domain|exemple-fictif.test"]],
  ])("personne non identifiée, %s : l'adresse exacte est exclue aussi", async (_label, keys) => {
    db.missions = [{ recipient_identity_keys: keys, metadata: {} }];
    const result = await applyWrongRecipient({ caseId: "case-3", source: "admin" });
    expect(result.excludedIdentities).toBe(keys.length + 1);
    expect(names()).toEqual([EXCLUDE, EVENT]);
    expect(db.rpcs[0].args.p_identity_keys).toEqual([
      ...keys,
      "address|contact@exemple-fictif.test",
    ]);
    // L'adresse ne va que dans les exclusions, jamais dans le journal.
    expect(JSON.stringify(db.rpcs[1])).not.toContain("@");
  });
});

describe("envoi du pilote à un autre destinataire qu'un avocat : son type est retiré, le pilote continue", () => {
  const serviceMission = {
    recipient_kind: "source_contact",
    recipient_identity_keys: [],
    metadata: { trigger: "autopilot", question_audience: "state_service" },
  };

  it("expéditeur vérifié ou administrateur", async () => {
    db.missions = [serviceMission];
    const result = await applyWrongRecipient({ caseId: "case-5", source: "reply" });
    expect(result).toEqual({
      stopped: false,
      suspendedTypes: ["state_service"],
      excludedIdentities: 1,
    });
    expect(names()).toEqual([EXCLUDE, SUSPEND, EVENT]);
    expect(db.rpcs[1].args).toEqual({
      p_recipient_types: ["state_service"],
      p_reason: "wrong_recipient",
      p_details: { caseId: "case-5", source: "reply" },
    });
  });

  it("greffe : reconnu à l'origine de son adresse, seul son type est retiré", async () => {
    db.missions = [
      {
        ...serviceMission,
        metadata: {
          trigger: "autopilot",
          question_audience: "other",
          address_origin: "court_registry_fallback",
        },
      },
    ];
    const result = await applyWrongRecipient({ caseId: "case-greffe", source: "reply" });
    expect(result.stopped).toBe(false);
    expect(db.rpcs[1].args).toMatchObject({ p_recipient_types: ["court_registry"] });
    expect(names()).not.toContain(STOP);
  });

  it("expéditeur non vérifié : l'adresse sollicitée est exclue, puis le type retiré ; un rejeu n'ajoute rien", async () => {
    db.missions = [{ ...serviceMission, recipient_identity_keys: ["manager|lyon|exemple anne"] }];
    expect(await stopAutopilotForUnverifiedWrongRecipient("case-6")).toBe(true);
    expect(db.rpcs).toEqual([
      { name: EXCLUDE, args: { p_identity_keys: [ADDRESS_KEY], p_reason: "wrong_recipient" } },
      {
        name: SUSPEND,
        args: {
          p_recipient_types: ["state_service"],
          p_reason: "wrong_recipient_unverified",
          p_details: { caseId: "case-6", source: "reply" },
        },
      },
    ]);
    expect(await stopAutopilotForUnverifiedWrongRecipient("case-6")).toBe(false);
    expect(names().filter((name) => name === SUSPEND)).toHaveLength(1);
    expect([...db.excluded]).toEqual([ADDRESS_KEY]);
    expect(db.events).toHaveLength(1);
  });

  it("expéditeur non vérifié, retrait en panne : l'adresse est déjà exclue", async () => {
    db.missions = [serviceMission];
    db.failing = SUSPEND;
    await expect(stopAutopilotForUnverifiedWrongRecipient("case-13")).rejects.toThrow();
    expect([...db.excluded]).toEqual([ADDRESS_KEY]);
  });

  it("type déjà fermé : aucun retrait annoncé, et le rejeu ne referme pas un type rouvert", async () => {
    db.missions = [serviceMission];
    db.openTypes.delete("state_service");
    expect(await stopAutopilotForUnverifiedWrongRecipient("case-14")).toBe(false);
    expect(await applyWrongRecipient({ caseId: "case-15", source: "reply" })).toMatchObject({
      stopped: false,
      suspendedTypes: [],
    });
    db.openTypes.add("state_service");
    expect(await stopAutopilotForUnverifiedWrongRecipient("case-14")).toBe(false);
    expect(db.openTypes).toContain("state_service");
  });

  it("dossier à deux types : retirés par un seul appel, repris en entier après une panne", async () => {
    db.missions = [
      serviceMission,
      { ...serviceMission, metadata: { trigger: "autopilot", question_audience: "notary" } },
    ];
    db.failing = SUSPEND;
    await expect(stopAutopilotForUnverifiedWrongRecipient("case-11")).rejects.toThrow();
    db.failing = null;
    expect(await stopAutopilotForUnverifiedWrongRecipient("case-11")).toBe(true);
    expect(names()).toEqual([EXCLUDE, EXCLUDE, SUSPEND]);
    expect(db.rpcs[2].args.p_recipient_types).toEqual(["state_service", "notary"]);
  });

  it("expéditeur non vérifié, puis confirmation d'un administrateur : l'identité et l'évènement suivent", async () => {
    db.missions = [{ ...serviceMission, recipient_identity_keys: ["manager|lyon|exemple anne"] }];
    await stopAutopilotForUnverifiedWrongRecipient("case-12");
    await applyWrongRecipient({ caseId: "case-12", source: "admin" });
    expect(names()).toEqual([EXCLUDE, SUSPEND, EXCLUDE, SUSPEND, EVENT]);
    expect([...db.excluded]).toEqual([ADDRESS_KEY, "manager|lyon|exemple anne"]);
  });

  it("type inconnu ou rôle non établi, ou un avocat dans le même dossier : arrêt du pilote", async () => {
    for (const missions of [
      [{ ...serviceMission, metadata: { trigger: "autopilot" } }],
      [{ ...serviceMission, metadata: { trigger: "autopilot", question_audience: "other" } }],
      [serviceMission, { recipient_identity_keys: [], metadata: { trigger: "autopilot" } }],
    ]) {
      db.rpcs = [];
      db.events = [];
      db.missions = missions;
      const result = await applyWrongRecipient({ caseId: "case-7", source: "reply" });
      expect(result.stopped).toBe(true);
      expect(names()).toContain(STOP);
      expect(names()).not.toContain(SUSPEND);
    }
  });
});

describe("adresse retrouvée par l'agent : seul son réglage se ferme, le pilote et les avocats continuent", () => {
  const searchedMission = {
    case_id: "case-20",
    recipient_identity_keys: ["lawyer|bordeaux|dupont jean"],
    metadata: {
      trigger: "autopilot",
      contact_discovery: { method: "agent_search_firm_website" },
    },
  };

  it("« mauvais destinataire » d'un expéditeur vérifié, rejeu compris", async () => {
    db.missions = [searchedMission];
    expect(await applyWrongRecipient({ caseId: "case-20", source: "reply" })).toEqual({
      stopped: false,
      suspendedTypes: [],
      searchedAddressesClosed: true,
      excludedIdentities: 2,
    });
    expect(names()).toEqual([EXCLUDE, CLOSE_SEARCHED, EVENT]);
    expect(db.rpcs[1].args).toEqual({
      p_reason: "wrong_recipient",
      p_case_id: "case-20",
      p_source: "reply",
    });
    await applyWrongRecipient({ caseId: "case-20", source: "reply" });
    expect(names()).toHaveLength(3);
  });

  it("expéditeur non vérifié", async () => {
    db.missions = [searchedMission];
    expect(await stopAutopilotForUnverifiedWrongRecipient("case-20")).toBe(true);
    expect(names()).toEqual([EXCLUDE, CLOSE_SEARCHED]);
  });

  it("rebond définitif ; rien pour une adresse de l'annonce ni pour un envoi manuel", async () => {
    db.missions = [searchedMission];
    await closeSearchedAddressesAfterBounce("resend-1");
    expect(db.rpcs).toEqual([
      {
        name: CLOSE_SEARCHED,
        args: { p_reason: "searched_address_bounced", p_case_id: "case-20", p_source: "bounce" },
      },
    ]);
    db.rpcs = [];
    for (const metadata of [
      { trigger: "autopilot", contact_discovery: { method: "source_data" } },
      { contact_discovery: { method: "agent_search_firm_website" } },
    ]) {
      db.missions = [{ ...searchedMission, metadata }];
      await closeSearchedAddressesAfterBounce("resend-1");
    }
    expect(db.rpcs).toEqual([]);
  });
});
