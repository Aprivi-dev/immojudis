import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const legal = vi.hoisted(() => ({ version: null as string | null }));
vi.mock("@/lib/legal-documents", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/legal-documents")>();
  return {
    ...original,
    LEGAL_DOCUMENTS: {
      ...original.LEGAL_DOCUMENTS,
      privacy: {
        ...original.LEGAL_DOCUMENTS.privacy,
        get version() {
          return legal.version ?? original.LEGAL_DOCUMENTS.privacy.version;
        },
      },
    },
  };
});
const mocks = vi.hoisted(() => ({ db: null as unknown as FakeSupabase }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => mocks.db.client.from(table),
    rpc: (name: string, args?: Record<string, unknown>) => mocks.db.client.rpc(name, args),
  },
}));

import { createFakeSupabase, type FakeSupabase } from "@/test/fake-supabase";
import {
  INFORMATION_AGENT_MAX_REQUESTS_PER_PERIOD,
  INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS,
  INFORMATION_AGENT_REPLY_PAUSE_DAYS,
  informationAgentAddressOrigin,
  informationAgentLegalFooterSections,
} from "@/lib/information-agent-compliance";
import {
  buildInformationAgentLegalFooter,
  assertInformationAgentPreviewFingerprint,
  informationAgentPreviewFingerprint,
} from "@/lib/information-agent/message-guards";
import { nextWorkingDay } from "@/lib/information-agent/paris-time";
import { buildThankYouMessage } from "@/lib/information-agent/thank-you-message";
import { loadThankYouFooterVersion } from "@/lib/information-agent/thank-you-recipient";
import {
  informationAgentThankYouOpen,
  THANK_YOU_FOOTER_VERSION,
  THANK_YOU_MIN_PRIVACY_VERSION,
} from "@/lib/information-agent/thank-you-switch";

const ENV = {
  INFORMATION_AGENT_THANK_YOU_ENABLED: "true",
  INFORMATION_AGENT_PORTAL_SECRET: "s".repeat(40),
  NEXT_PUBLIC_LEGAL_ENTITY_NAME: "Exemple Éditions SAS",
  NEXT_PUBLIC_LEGAL_ENTITY_ADDRESS: "1 rue de l’Exemple, 99000 Exempleville",
  NEXT_PUBLIC_LEGAL_CONTACT_EMAIL: "contact@editeur.example",
};
const CLOSED = { ...ENV, INFORMATION_AGENT_THANK_YOU_ENABLED: undefined };
/** Dernière version de la politique qui n'annonçait pas le remerciement. */
const EARLIER_PRIVACY_VERSION = "2026-12-25.1";
const CURRENT_SENTENCE =
  "Nous vous écrivons au plus une fois par période de 30 jours, toutes ventes confondues, et sans relance. Si vous répondez, nous pouvons vous écrire au sujet d’une autre vente, au plus tôt 7 jours après votre réponse, dans la limite de trois demandes par période de 30 jours.";
const ANNOUNCED_SENTENCE =
  "Nous vous envoyons au plus une demande par période de 30 jours, toutes ventes confondues, et sans relance. Si vous répondez, nous pouvons vous en envoyer une au sujet d’une autre vente, au plus tôt 7 jours après votre réponse, dans la limite de trois demandes par période de 30 jours. Vous pouvez recevoir en plus, une seule fois par demande, un message automatique de remerciement, sans nouvelle question.";

const SALE = "11111111-1111-4111-8111-111111111111";
const EMAIL = "cabinet@fictel.example";
const IDENTITY = "lawyer|bordeaux|fictel jeanne";

type Recipient = Parameters<typeof loadThankYouFooterVersion>[0];
/** Demande à un destinataire, relevé au registre avec l'origine donnée (l'annonce par défaut). */
async function footer(
  change: Partial<Recipient> = {},
  env: Record<string, string | undefined> = ENV,
  registry: Record<string, unknown> = {},
) {
  const recipient: Recipient = {
    saleId: SALE,
    email: EMAIL,
    identityKeys: [IDENTITY],
    recipientKind: "source_lawyer",
    addressOriginKind: "sale_listing",
    role: "lawyer",
    saleAudience: null,
    ...change,
  };
  mocks.db.tables.information_agent_contacts = [
    {
      normalized_email: recipient.email,
      scope_sale_id: SALE,
      source_kind: recipient.addressOriginKind,
      observed_at: new Date(Date.now() - 86_400_000).toISOString(),
      metadata: {},
      ...registry,
    },
  ];
  return buildInformationAgentLegalFooter({
    appUrl: "https://immojudis.example",
    email: recipient.email,
    addressOrigin: informationAgentAddressOrigin({ sourceKind: "sale_listing" }),
    recipientKind: recipient.recipientKind,
    thankYouFooterVersion: await loadThankYouFooterVersion(recipient, env),
    env,
  });
}
const wording = async (...input: Parameters<typeof footer>) =>
  informationAgentLegalFooterSections(await footer(...input))
    .map((section) => section.text)
    .join(" ");

beforeEach(() => {
  mocks.db = createFakeSupabase(
    {
      information_agent_autopilot_settings: [{ singleton: true, mode: "live" }],
      information_agent_autopilot_exclusions: [],
    },
    { rpc: () => ({ data: null, error: null, count: null }) },
  );
});
afterEach(() => {
  legal.version = null;
});

describe("interrupteur du remerciement", () => {
  it("la politique publiée l'annonce, mais n'ouvre rien sans la variable", () => {
    expect(informationAgentThankYouOpen(ENV)).toBe(true);
    expect(informationAgentThankYouOpen(CLOSED)).toBe(false);
  });

  it("une politique antérieure remise en ligne ferme, même avec la variable", () => {
    legal.version = EARLIER_PRIVACY_VERSION;
    expect(informationAgentThankYouOpen(ENV)).toBe(false);
  });

  it("ouvre avec la valeur exacte « true » et la version qui annonce ce message", () => {
    legal.version = THANK_YOU_MIN_PRIVACY_VERSION;
    expect(informationAgentThankYouOpen(ENV)).toBe(true);
    for (const value of [undefined, "", "TRUE", " true", "1"]) {
      expect(informationAgentThankYouOpen({ INFORMATION_AGENT_THANK_YOU_ENABLED: value })).toBe(
        false,
      );
    }
  });
});

describe("pied de la demande", () => {
  it("annonce les délais et le plafond que le code applique", () => {
    const limits = [
      INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS,
      INFORMATION_AGENT_REPLY_PAUSE_DAYS,
      INFORMATION_AGENT_MAX_REQUESTS_PER_PERIOD,
    ];
    expect(limits).toEqual([30, 7, 3]);
  });

  it.each([
    ["variable absente", CLOSED, THANK_YOU_MIN_PRIVACY_VERSION],
    ["politique qui ne l'annonce pas", ENV, EARLIER_PRIVACY_VERSION],
  ])("fermé (%s) : pied inchangé, rien n'est lu", async (_label, env, version) => {
    legal.version = version;
    expect((await footer({}, env)).thankYouFooterVersion).toBeNull();
    expect(await wording({}, env)).toContain(CURRENT_SENTENCE);
    expect(await wording({}, env)).not.toContain("remerciement");
    expect(mocks.db.queries).toEqual([]);
    expect(mocks.db.rpcCalls).toEqual([]);
  });

  describe("empreinte d'aperçu", () => {
    const content = {
      missionId: "mission",
      recipientEmail: EMAIL,
      subject: "Objet",
      bodyText: "Texte",
    };
    const fingerprint = (thankYouFooterVersion: string | null) =>
      informationAgentPreviewFingerprint(
        { adminId: "admin", ...content, thankYouFooterVersion },
        ENV,
      )!;
    const check = (previewFingerprint: string, open: boolean) => {
      vi.stubEnv("INFORMATION_AGENT_PORTAL_SECRET", ENV.INFORMATION_AGENT_PORTAL_SECRET);
      vi.stubEnv("INFORMATION_AGENT_THANK_YOU_ENABLED", open ? "true" : undefined);
      return assertInformationAgentPreviewFingerprint({
        adminId: "admin",
        input: { ...content, previewFingerprint },
      }).thankYouFooterVersion;
    };
    afterEach(() => vi.unstubAllEnvs());

    it("pied habituel : empreinte figée, elle ne change qu'avec la version du rendu", () => {
      expect(fingerprint(null)).toBe(
        "aa18545fd51527001fc45582f8e10c9af74df8d5cbed44135514ec4015168442",
      );
    });

    it("rend le pied que l'aperçu affichait ; un aperçu d'avant l'ouverture reste admis, sans annonce", () => {
      expect(check(fingerprint(null), true)).toBeNull();
      expect(check(fingerprint(THANK_YOU_FOOTER_VERSION), true)).toBe(THANK_YOU_FOOTER_VERSION);
      expect(check(fingerprint(null), false)).toBeNull();
    });

    it("refuse une annonce après la fermeture, et toute empreinte inconnue", () => {
      expect(() => check(fingerprint(THANK_YOU_FOOTER_VERSION), false)).toThrow("depuis l’aperçu");
      expect(() => check(fingerprint("autre_pied"), true)).toThrow("depuis l’aperçu");
      expect(() => check("a".repeat(64), true)).toThrow("depuis l’aperçu");
    });
  });

  it("ouvert : l'avocat poursuivant de l'annonce reçoit la phrase, même si la demande est validée à la main", async () => {
    expect((await footer()).thankYouFooterVersion).toBe(THANK_YOU_FOOTER_VERSION);
    expect(await wording()).toContain(ANNOUNCED_SENTENCE);
    expect(await wording()).not.toContain(CURRENT_SENTENCE);
  });

  it.each<[string, Partial<Recipient>, Record<string, unknown>?]>([
    ["notaire", { role: "notary" }],
    ["adresse du notariat", { email: "office@notaires.fr" }],
    ["vente notariale", { saleAudience: "notary" }],
    ["vente de l'État", { saleAudience: "state_service" }],
    ["nature de la vente inconnue", { saleAudience: undefined }],
    ["professionnel saisi à la main", { recipientKind: "manual_professional" }],
    ["greffe", { addressOriginKind: "court_registry_fallback" }],
    ["gmail.com", { email: "jeanne.fictel@gmail.com" }],
    ["orange.fr", { email: "jeanne.fictel@orange.fr" }],
    ["adresse retrouvée sur le site du cabinet", { addressOriginKind: "firm_website" }],
    ["adresse retrouvée dans une autre annonce", { addressOriginKind: "other_listing" }],
    ["adresse saisie par l'équipe", { addressOriginKind: "admin_entry" }],
    ["autre origine au registre", {}, { source_kind: "admin_entry" }],
    ["origine inconnue", { addressOriginKind: null }],
    ["adresse absente du registre", {}, { normalized_email: "autre@fictel.example" }],
    ["avocat sans identité", { identityKeys: [] }],
    ["vente inconnue", { saleId: null }],
  ])("ouvert, pied inchangé : %s", async (_label, change, registry) => {
    expect((await footer(change, ENV, registry)).thankYouFooterVersion).toBeNull();
    expect(await wording(change, ENV, registry)).toBe(await wording(change, CLOSED, registry));
  });

  it("ouvert, pied inchangé : identité exclue du pilote", async () => {
    mocks.db.tables.information_agent_autopilot_exclusions = [{ identity_key: IDENTITY }];
    expect((await footer()).thankYouFooterVersion).toBeNull();
  });

  it("ouvert, réglages illisibles : pied habituel, code au journal sans adresse", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { from } = mocks.db.client;
    mocks.db.client.from = (table: string) => {
      if (table === "information_agent_autopilot_settings") {
        throw Object.assign(new Error(`panne pour ${EMAIL}`), { code: "57014" });
      }
      return from(table);
    };
    expect((await footer()).thankYouFooterVersion).toBeNull();
    expect(log.mock.calls.map(([line]) => JSON.parse(line as string))).toEqual([
      { scope: "information_agent.thank_you", stage: "footer", errorName: "Error", code: "57014" },
    ]);
    log.mockRestore();
  });

  it("ouvert : la première collecte de l'adresse, propre aux demandes, n'est pas lue", async () => {
    await footer();
    expect(mocks.db.rpcCalls).toEqual([]);
  });
});

describe("texte du remerciement", () => {
  const message = (recipientName: string | null, saleSnapshot: unknown) =>
    buildThankYouMessage({
      requestSubject: "Maison à Valmont",
      requestSentAt: "2026-11-06T09:00:00Z",
      recipientName,
      saleSnapshot,
    });

  it.each([
    ["Maître Jeanne Fictel", "Bonjour Maître Jeanne Fictel,"],
    ["Me FICTEL, avocat au barreau de Lyon", "Bonjour Maître FICTEL,"],
    ["Jeanne Fictel", "Bonjour,"],
    ["Cabinet Fictel et associés", "Bonjour,"],
    ["Maître Fictel et Maître Exemple", "Bonjour,"],
    ["Maître 12 rue du Port", "Bonjour,"],
    ["Maître chargée de la vente", "Bonjour,"],
    ["Me Fictel de la SCP Exemple", "Bonjour,"],
    ["Me FICTEL SELARL EXEMPLE", "Bonjour,"],
    ["ME FICTEL ET ASSOCIÉS", "Bonjour,"],
    ["Me Anne-Marie L’Exemple", "Bonjour Maître Anne-Marie L’Exemple,"],
    [null, "Bonjour,"],
  ])("salutation : %s", (name, expected) => {
    expect(message(name, { title: "Maison", city: "Valmont" })!.bodyText.split("\n")[0]).toBe(
      expected,
    );
  });

  it("nomme le bien et la ville, sans répéter la ville ; refuse sans eux", () => {
    expect(message(null, { title: "Maison", city: "Valmont" })!.bodyText).toContain(
      "cette vente : Maison, Valmont.",
    );
    expect(message(null, { title: "Maison à Valmont", city: "Valmont" })!.bodyText).toContain(
      "cette vente : Maison à Valmont.",
    );
    expect(message(null, { title: "Maison" })).toBeNull();
    expect(message(null, null)).toBeNull();
  });
});

it.each([
  ["2026-11-06", "2026-11-09"],
  ["2026-11-10", "2026-11-12"],
  ["2026-12-24", "2026-12-28"],
  ["2026-12-31", "2027-01-04"],
])("jour ouvré suivant le %s : %s", (day, next) => {
  expect(nextWorkingDay(day)).toBe(next);
});
