import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  missions: [] as Array<Record<string, unknown>>,
  alreadyApplied: false,
  rpcs: [] as Array<{ name: string; args: Record<string, unknown> }>,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          // Missions du dossier : `.eq("case_id").limit()` ; journal : `.eq("kind").eq("details->>caseId").limit()`.
          limit: async () => ({
            data: db.missions.map((mission) => ({
              recipient_kind: "source_lawyer",
              recipient_email: "Contact@exemple-fictif.test",
              ...mission,
            })),
            error: null,
          }),
          eq: () => ({
            limit: async () => ({
              data:
                table === "information_agent_autopilot_events" && db.alreadyApplied
                  ? [{ id: "e" }]
                  : [],
              error: null,
            }),
          }),
        }),
        // Journal des arrêts : `.in("kind").eq("reason").eq("details->>caseId").limit()`.
        in: () => ({
          eq: () => ({
            eq: () => ({
              limit: async () => ({ data: db.alreadyApplied ? [{ id: "e" }] : [], error: null }),
            }),
          }),
        }),
      }),
    }),
    rpc: async (name: string, args: Record<string, unknown>) => {
      db.rpcs.push({ name, args });
      return { error: null };
    },
  },
}));

import { detectWrongRecipientSignal } from "./reply-intent";
import { applyWrongRecipient, stopAutopilotForUnverifiedWrongRecipient } from "./wrong-recipient";

beforeEach(() => {
  db.alreadyApplied = false;
  db.missions = [];
  db.rpcs = [];
});

describe("détection « ce n'est pas moi »", () => {
  it.each([
    "Bonjour, ce n'est pas moi qui suis en charge, vous vous trompez de destinataire.",
    "Je ne suis pas l'avocat poursuivant de ce dossier.",
    "Je ne suis pas l’avocat de cette vente.",
    "Erreur de destinataire, merci de vérifier.",
    "Mauvais destinataire.",
    "Je ne suis pas la bonne personne pour ce dossier.",
    "Je ne suis pas concerné par ce dossier.",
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
  ])("vocabulaire voisin : le doute va en relecture humaine (%s)", (text) => {
    expect(detectWrongRecipientSignal(text)).toBe("possible");
  });

  it.each([
    "Bonjour, voici le cahier des conditions de vente. Cordialement.",
    "Oui, d'accord, pièces ci-jointes.",
    "",
  ])("aucun signal : %j", (text) => {
    expect(detectWrongRecipientSignal(text)).toBeNull();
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

    expect(result).toEqual({ stopped: true, suspendedTypes: [], excludedIdentities: 1 });
    expect(db.rpcs.map((call) => call.name)).toEqual([
      "record_information_agent_autopilot_exclusions",
      "record_information_agent_autopilot_event",
      "record_information_agent_autopilot_auto_stop",
    ]);
    expect(db.rpcs[0].args).toMatchObject({ p_identity_keys: ["lawyer|bordeaux|dupont jean"] });
    expect(db.rpcs[1].args).toMatchObject({ p_kind: "wrong_recipient" });
    expect(db.rpcs[2].args).toMatchObject({ p_reason: "wrong_recipient" });
    expect(JSON.stringify(db.rpcs)).not.toMatch(/@/);
  });

  it("après un envoi manuel : l'identité repasse en validation manuelle, le pilote n'est pas arrêté", async () => {
    db.missions = [{ recipient_identity_keys: ["lawyer|paris|martin anne"], metadata: {} }];

    const result = await applyWrongRecipient({ caseId: "case-2", source: "admin" });

    expect(result).toEqual({ stopped: false, suspendedTypes: [], excludedIdentities: 1 });
    expect(db.rpcs.map((call) => call.name)).not.toContain(
      "record_information_agent_autopilot_auto_stop",
    );
  });

  it("est idempotent : un rejeu du webhook ou un second clic n'écrit rien de plus", async () => {
    db.alreadyApplied = true;
    db.missions = [
      {
        recipient_identity_keys: ["lawyer|bordeaux|dupont jean"],
        metadata: { trigger: "autopilot" },
      },
    ];

    const result = await applyWrongRecipient({ caseId: "case-1", source: "reply" });

    expect(result).toEqual({
      stopped: false,
      suspendedTypes: [],
      excludedIdentities: 0,
      alreadyApplied: true,
    });
    expect(db.rpcs).toEqual([]);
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
    expect(db.rpcs.map((call) => call.name)).toEqual([
      "record_information_agent_autopilot_exclusions",
      "record_information_agent_autopilot_event",
    ]);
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
  const names = () => db.rpcs.map((call) => call.name);

  it("expéditeur vérifié ou administrateur", async () => {
    db.missions = [serviceMission];
    const result = await applyWrongRecipient({ caseId: "case-5", source: "reply" });
    expect(result).toEqual({
      stopped: false,
      suspendedTypes: ["state_service"],
      excludedIdentities: 1,
    });
    expect(names()).toEqual([
      "record_information_agent_autopilot_exclusions",
      "record_information_agent_autopilot_event",
      "suspend_information_agent_autopilot_recipient_type",
    ]);
    expect(db.rpcs[2].args).toEqual({
      p_recipient_type: "state_service",
      p_reason: "wrong_recipient",
      p_details: { caseId: "case-5", source: "reply" },
    });
  });

  it("expéditeur non vérifié : même retrait, sans exclusion ; un rejeu n'écrit rien", async () => {
    db.missions = [serviceMission];
    expect(await stopAutopilotForUnverifiedWrongRecipient("case-6")).toBe(true);
    expect(db.rpcs).toEqual([
      {
        name: "suspend_information_agent_autopilot_recipient_type",
        args: {
          p_recipient_type: "state_service",
          p_reason: "wrong_recipient_unverified",
          p_details: { caseId: "case-6", source: "reply" },
        },
      },
    ]);
    db.alreadyApplied = true;
    expect(await stopAutopilotForUnverifiedWrongRecipient("case-6")).toBe(false);
    expect(db.rpcs).toHaveLength(1);
  });

  it("type inconnu, ou un avocat dans le même dossier : arrêt du pilote", async () => {
    for (const missions of [
      [{ ...serviceMission, metadata: { trigger: "autopilot" } }],
      [serviceMission, { recipient_identity_keys: [], metadata: { trigger: "autopilot" } }],
    ]) {
      db.rpcs = [];
      db.missions = missions;
      const result = await applyWrongRecipient({ caseId: "case-7", source: "reply" });
      expect(result.stopped).toBe(true);
      expect(names()).toContain("record_information_agent_autopilot_auto_stop");
      expect(names()).not.toContain("suspend_information_agent_autopilot_recipient_type");
    }
  });
});
