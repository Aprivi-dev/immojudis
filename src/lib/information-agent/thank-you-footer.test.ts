import { afterEach, describe, expect, it, vi } from "vitest";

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
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

import {
  informationAgentAddressOrigin,
  informationAgentLegalFooterSections,
} from "@/lib/information-agent-compliance";
import {
  buildInformationAgentLegalFooter,
  informationAgentPreviewFingerprint,
} from "@/lib/information-agent/message-guards";
import { nextWorkingDay } from "@/lib/information-agent/paris-time";
import { buildThankYouMessage } from "@/lib/information-agent/thank-you-message";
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
  "Nous vous écrivons au plus une fois par période de 30 jours, toutes ventes confondues, et sans relance.";
const ANNOUNCED_SENTENCE =
  "Nous vous envoyons au plus une demande par période de 30 jours, toutes ventes confondues, et sans relance. Si vous y répondez, vous pouvez recevoir en plus, une seule fois, un message automatique de remerciement, sans nouvelle question.";

type FooterInput = Partial<Parameters<typeof buildInformationAgentLegalFooter>[0]>;
const footer = (input: FooterInput = {}, env: Record<string, string | undefined> = ENV) =>
  buildInformationAgentLegalFooter({
    appUrl: "https://immojudis.example",
    email: "cabinet@fictel.example",
    addressOrigin: informationAgentAddressOrigin({ sourceKind: "sale_listing" }),
    recipientKind: "source_lawyer",
    recipientRole: "lawyer",
    saleAudience: null,
    env,
    ...input,
  });
const wording = (input?: FooterInput, env?: Record<string, string | undefined>) =>
  informationAgentLegalFooterSections(footer(input, env))
    .map((section) => section.text)
    .join(" ");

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
  it.each([
    ["variable absente", CLOSED, THANK_YOU_MIN_PRIVACY_VERSION],
    ["politique qui ne l'annonce pas", ENV, EARLIER_PRIVACY_VERSION],
  ])("fermé (%s) : pied et empreinte d'aperçu inchangés", (_label, env, version) => {
    legal.version = version;
    expect(footer({}, env).thankYouFooterVersion).toBeNull();
    expect(wording({}, env)).toContain(CURRENT_SENTENCE);
    expect(wording({}, env)).not.toContain("remerciement");
    const content = {
      adminId: "admin",
      missionId: "mission",
      recipientEmail: "cabinet@fictel.example",
      subject: "Objet",
      bodyText: "Texte",
    };
    legal.version = null;
    const today = informationAgentPreviewFingerprint(content, CLOSED);
    legal.version = version;
    expect(informationAgentPreviewFingerprint(content, env)).toBe(today);
    // Ouvert : un aperçu affiché avant l'ouverture montrait un autre pied, il est à refaire.
    legal.version = THANK_YOU_MIN_PRIVACY_VERSION;
    expect(informationAgentPreviewFingerprint(content, ENV)).not.toBe(today);
  });

  it("ouvert : l'avocat poursuivant reçoit la phrase qui l'annonce, avec sa version", () => {
    legal.version = THANK_YOU_MIN_PRIVACY_VERSION;
    expect(footer().thankYouFooterVersion).toBe(THANK_YOU_FOOTER_VERSION);
    expect(wording()).toContain(ANNOUNCED_SENTENCE);
    expect(wording()).not.toContain(CURRENT_SENTENCE);
  });

  it.each<[string, FooterInput]>([
    ["notaire", { recipientRole: "notary" }],
    ["adresse du notariat", { email: "office@notaires.fr" }],
    ["vente notariale", { saleAudience: "notary" }],
    ["vente de l'État", { saleAudience: "state_service" }],
    ["nature de la vente inconnue", { saleAudience: undefined }],
    ["professionnel saisi à la main", { recipientKind: "manual_professional" }],
    [
      "greffe",
      { addressOrigin: informationAgentAddressOrigin({ sourceKind: "court_registry_fallback" }) },
    ],
  ])("ouvert, pied inchangé : %s", (_label, input) => {
    legal.version = THANK_YOU_MIN_PRIVACY_VERSION;
    const open = wording(input);
    expect(footer(input).thankYouFooterVersion).toBeNull();
    legal.version = null;
    expect(open).toBe(wording(input));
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
