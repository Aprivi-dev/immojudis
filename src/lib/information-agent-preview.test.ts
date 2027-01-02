import { informationAgentAudienceTemplateFingerprint } from "@/lib/information-agent/template-fingerprint";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  mission: {} as Record<string, unknown>,
  contacts: [] as Array<Record<string, unknown>>,
  identityOppositions: [] as Array<Record<string, unknown>>,
  writes: [] as Array<[string, string, unknown]>,
  sale: null as Record<string, unknown> | null,
  /** Table dont la lecture échoue (panne de la base). */
  failing: null as string | null,
  /** Validations du jour de l'administrateur (compte de `information_agent_missions`). */
  approvedToday: 0,
}));

vi.mock("@/integrations/supabase/client.server", () => {
  class Query {
    private filters: Array<[string, unknown]> = [];
    private requested: unknown[] | null = null;
    private keyPattern: RegExp | null = null;
    private suffix = "";
    constructor(private readonly table: string) {}
    select() {
      return this;
    }
    eq(column: string, value: unknown) {
      this.filters.push([column, value]);
      return this;
    }
    is(column: string, value: unknown) {
      this.filters.push([column, value]);
      return this;
    }
    in(_column: string, values: unknown[]) {
      this.requested = values;
      return this;
    }
    contains() {
      return this;
    }
    containedBy() {
      return this;
    }
    filter(_column: string, _operator: "match", pattern: string) {
      this.keyPattern = new RegExp(pattern);
      return this;
    }
    ilike() {
      return this;
    }
    like(_column: string, pattern: string) {
      this.suffix = pattern.slice(1);
      return this;
    }
    overlaps() {
      return this;
    }
    neq() {
      return this;
    }
    or() {
      return this;
    }
    gte() {
      return this;
    }
    lte() {
      return this;
    }
    order() {
      return this;
    }
    limit() {
      return this;
    }
    insert(values: unknown) {
      db.writes.push([this.table, "insert", values]);
      return this;
    }
    update(values: unknown) {
      db.writes.push([this.table, "update", values]);
      return this;
    }
    upsert(values: unknown) {
      db.writes.push([this.table, "upsert", values]);
      return this;
    }
    async single() {
      return { data: { ...db.mission }, error: null };
    }
    async maybeSingle() {
      if (this.table === db.failing) {
        return { data: null, error: { code: "57014", message: "panne pour cabinet@example.test" } };
      }
      // Relecture de la vente à l'aperçu et à l'envoi : disponible, sans date ni prix.
      return {
        data:
          this.table === "auction_sales"
            ? (db.sale ?? { status: "active", sale_date: null, starting_price_eur: null })
            : null,
        error: null,
      };
    }
    then(onFulfilled: (value: { data: unknown; error: unknown }) => unknown) {
      if (this.table === db.failing) {
        const error = { code: "57014", message: "canceling statement for cabinet@example.test" };
        return Promise.resolve({ data: null, error }).then(onFulfilled);
      }
      const data =
        this.table === "information_agent_contacts"
          ? db.contacts.filter(
              (row) =>
                this.filters.every(([column, value]) => (row[column] ?? null) === value) &&
                String(row.normalized_email).endsWith(this.suffix),
            )
          : this.table === "information_agent_identity_oppositions"
            ? // Comme en base : seules les clés demandées sont rendues.
              db.identityOppositions.filter(
                (row) =>
                  this.keyPattern?.test(String(row.identity_key)) ??
                  this.requested?.includes(row.identity_key),
              )
            : [];
      const count = this.table === "information_agent_missions" ? db.approvedToday : null;
      return Promise.resolve({ data, error: null, count }).then(onFulfilled);
    }
  }
  return {
    supabaseAdmin: {
      from: (table: string) => new Query(table),
      rpc: vi.fn(async () => ({ data: null, error: null })),
    },
  };
});

const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email-alerts", () => ({ sendResendEmail: send }));

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { runAdminInformationAgentAction } from "@/lib/information-agent";
import { INFORMATION_AGENT_AI_PROVIDER } from "@/lib/information-agent-ai-provider";
import {
  INFORMATION_AGENT_NO_QUESTION_MESSAGE,
  INFORMATION_AGENT_OUTDATED_QUESTIONS_MESSAGE,
  INFORMATION_AGENT_OUTDATED_TEMPLATE_MESSAGE,
  INFORMATION_AGENT_SALE_HIDDEN_MESSAGE,
  INFORMATION_AGENT_UNVERIFIED_ADDRESS_MESSAGE,
} from "@/lib/information-agent/draft-checks";
import { INFORMATION_AGENT_IDENTITY_OPPOSED_MESSAGE } from "@/lib/information-agent/contacts";
import { INFORMATION_AGENT_ORIGIN_REQUIRED_MESSAGE } from "@/lib/information-agent/address-origin";
import { previewAdminInformationAgentMission } from "@/lib/information-agent/preview";
import { adminDailyApprovalCapMessage } from "@/lib/information-agent/approval-cap";
import { issueAutopilotTrigger } from "@/lib/information-agent/schemas";

const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ADMIN = { isAdmin: true, userId: ADMIN_ID } as never;
const SALE_ID = "11111111-1111-4111-8111-111111111111";
const MISSION_ID = "22222222-2222-4222-8222-222222222222";
const content = {
  missionId: MISSION_ID,
  recipientEmail: "cabinet@example.test",
  recipientName: "Maître Jean Dupont",
  subject: "Appartement à Bordeaux — précisions pour Immojudis",
  bodyText:
    "Bonjour Maître Jean Dupont,\n\n- Pourriez-vous nous transmettre le procès-verbal descriptif ?",
};

beforeEach(() => {
  db.writes.length = 0;
  db.sale = null;
  db.failing = null;
  db.approvedToday = 0;
  db.identityOppositions = [];
  db.contacts = [
    {
      normalized_email: "cabinet@example.test",
      scope_sale_id: SALE_ID,
      source_kind: "sale_listing",
      source_name: "licitor",
      source_url: "https://www.licitor.com/annonce/109972.html",
      observed_at: "2026-10-12T08:00:00Z",
      observed_by: "agent",
      opposition_status: "unknown",
      bounce_status: "none",
    },
  ];
  db.mission = {
    id: MISSION_ID,
    user_id: ADMIN_ID,
    sale_id: SALE_ID,
    case_id: "33333333-3333-4333-8333-333333333333",
    status: "draft",
    recipient_email: "cabinet@example.test",
    recipient_kind: "source_lawyer",
    created_at: "2026-10-13T09:30:00Z",
    question_keys: ["documents"],
    sale_snapshot: { title: "Appartement à Bordeaux", tribunal: "Tribunal judiciaire de Bordeaux" },
    metadata: {
      contact_identity: {
        listing: null,
        lawyer_names: [],
        role: "lawyer",
        bar: "Bordeaux",
        city: "Bordeaux",
      },
      question_audience: "lawyer",
    },
  };
  vi.stubEnv(
    "INFORMATION_AGENT_PORTAL_SECRET",
    "portal-secret-that-is-at-least-32-characters-long",
  );
  vi.stubEnv("INFORMATION_AGENT_OUTBOUND_ENABLED", "true");
  vi.stubEnv("INFORMATION_AGENT_OUTBOUND_CANARY_ONLY", "false");
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.stubEnv("INFORMATION_AGENT_EMAIL_FROM", "agent@example.test");
  vi.stubEnv("INFORMATION_AGENT_INBOUND_DOMAIN", "reponses.example.test");
  vi.stubEnv("SITE_URL", "https://immojudis.example");
  vi.stubEnv("NEXT_PUBLIC_LEGAL_ENTITY_NAME", "Immojudis SAS");
  vi.stubEnv("NEXT_PUBLIC_LEGAL_ENTITY_ADDRESS", "1 rue de la Paix, 33000 Bordeaux");
  vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "contact@immojudis.example");
  send.mockReset();
  vi.mocked(supabaseAdmin.rpc).mockClear();
});

afterEach(() => vi.unstubAllEnvs());

describe("aperçu obligatoire avant tout envoi manuel", () => {
  it("une panne d'un contrôle bloque l'envoi sans recopier le texte de la base", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.failing = "information_agent_identity_oppositions";
    const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });
    expect(result.blockers).toContain("Contrôle impossible pour le moment : réessayez l’aperçu.");
    expect(result.blockers.join(" ")).not.toMatch(/canceling statement|cabinet@/);
    // Le journal n'en a que le code.
    expect(JSON.stringify(log.mock.calls)).toContain("57014");
    expect(JSON.stringify(log.mock.calls)).not.toContain("canceling statement");
  });

  it("plafond de validations du jour : bloque l'aperçu d'un administrateur, pas celui du pilote", async () => {
    db.approvedToday = 30;
    const manual = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });
    expect(manual.blockers).toContain(adminDailyApprovalCapMessage(30));
    // Le pilote a ses propres plafonds : son envoi ignore déjà celui des administrateurs, son aperçu aussi.
    const pilot = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input: content,
      trigger: issueAutopilotTrigger("run-1"),
    });
    expect(pilot.blockers).not.toContain(adminDailyApprovalCapMessage(30));
  });

  it("montre l'e-mail exact sans rien écrire ni envoyer", async () => {
    const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });

    expect(result.blockers).toEqual([]);
    expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    // `cabinet@…` est générique, mais le message nomme « Maître Jean Dupont » : origine et catégories
    // ordinaires, plus la portée de l'opposition avec le mot « cabinet ».
    expect(result.addressOrigin).toEqual({
      text: "Votre adresse professionnelle figure dans l’annonce publique de cette vente sur Licitor (https://www.licitor.com/annonce/109972.html), consultée le 12/10/2026.",
      url: "https://www.licitor.com/annonce/109972.html",
      automated: false,
      known: true,
    });
    for (const output of [result.preview.html, result.preview.text]) {
      expect(output).toContain("procès-verbal descriptif");
      expect(output).toContain("Immojudis SAS");
      expect(output).toContain("https://www.licitor.com/annonce/109972.html");
      expect(output).not.toContain("compte professionnel");
      expect(output).not.toContain("service professionnel");
      expect(output).toContain("https://immojudis.example/api/information-agent/opt-out?e=");
      // Pied art. 14 complet : catégories de données, destinataires dont l'IA, durées, droits,
      // opposition et réclamation CNIL.
      expect(output).toContain("Pourquoi ce message");
      expect(output).toContain("Appartement à Bordeaux");
      expect(output).toContain("Ce message ne contient aucune offre commerciale.");
      expect(output).toContain("votre nom, votre fonction, votre adresse professionnelle");
      expect(output).not.toContain("si vous répondez, le nom, la fonction");
      expect(output).toContain(
        "Si vous vous opposez depuis l’adresse de contact de votre cabinet, nous n’écrirons plus à aucune adresse de ce cabinet.",
      );
      expect(output).not.toMatch(/votre étude|votre service/);
      // Libellé du prestataire d'IA tiré de son entrée unique.
      expect(output).toContain(
        `${INFORMATION_AGENT_AI_PROVIDER.name} (${INFORMATION_AGENT_AI_PROVIDER.country})`,
      );
      expect(output).toContain("12 mois si vous ne répondez pas");
      expect(output).toContain("12 mois si vous ne répondez pas");
      expect(output).toContain("24 mois après le dernier échange");
      expect(output).toContain("accès, rectification, effacement et limitation");
      expect(output).toContain("vous opposer à tout moment, sans motif");
      expect(output).toContain("https://www.cnil.fr/fr/plaintes");
      expect(output).not.toContain("retrouvée automatiquement");
      // J10 : l'avocat poursuivant apprend que sa réponse peut être affichée, et comment la retirer.
      expect(output).toContain(
        "Les informations que vous nous transmettez peuvent être affichées sur la fiche publique de cette vente, sans votre nom ;",
      );
    }
    expect(db.writes).toEqual([]);
    expect(supabaseAdmin.rpc).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("n'annonce la mention de l'avocat poursuivant qu'à lui, pas à une adresse remplacée", async () => {
    const replaced = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input: { ...content, recipientEmail: "autre-cabinet@example.test" },
    });
    // L'adresse remplacée sera enregistrée « manual_professional » à l'envoi : la fiche ne lui attribuera rien,
    // et le pied le dit (sans nom ni qualité).
    expect(replaced.preview.text).toContain(
      "Affichage sur la fiche : Les informations que vous nous transmettez peuvent compléter ou corriger la fiche publique de cette vente, sans votre nom ni votre qualité. Pour les faire retirer : répondez à cet email.",
    );
    expect(replaced.preview.text).not.toContain("Source : avocat poursuivant");
  });

  describe("pied qui annonce le remerciement", () => {
    const ANNOUNCED =
      "Vous pouvez recevoir en plus, une seule fois par demande, un message automatique";
    const preview = async () => {
      const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });
      expect(result.blockers).toEqual([]);
      return {
        fingerprint: result.fingerprint,
        announced: [result.preview.html, result.preview.text].map((output) =>
          output.includes(ANNOUNCED),
        ),
      };
    };
    beforeEach(() => {
      Object.assign(db.mission.metadata as object, { sale_audience: null });
      db.contacts[0]!.observed_at = new Date(Date.now() - 86_400_000).toISOString();
    });

    it("ouvert, adresse de l'annonce : affiché, et inscrit dans l'empreinte", async () => {
      const closed = await preview();
      expect(closed.announced).toEqual([false, false]);
      vi.stubEnv("INFORMATION_AGENT_THANK_YOU_ENABLED", "true");
      const open = await preview();
      expect(open.announced).toEqual([true, true]);
      expect(open.fingerprint).not.toBe(closed.fingerprint);
    });

    it("ouvert, réglages illisibles : pied habituel et son empreinte, sans blocage", async () => {
      const closed = await preview();
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.stubEnv("INFORMATION_AGENT_THANK_YOU_ENABLED", "true");
      db.failing = "information_agent_autopilot_settings";
      expect(await preview()).toEqual(closed);
    });
  });

  it("signale un contact opposé et l'absence d'origine connue comme bloquants", async () => {
    db.contacts = [
      {
        normalized_email: "autre@example.test",
        scope_sale_id: null,
        opposition_status: "opposed",
        bounce_status: "none",
      },
    ];
    const result = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input: { ...content, recipientEmail: "autre@example.test" },
    });

    expect(result.blockers).toEqual(
      expect.arrayContaining([
        expect.stringContaining("opposé"),
        INFORMATION_AGENT_ORIGIN_REQUIRED_MESSAGE,
      ]),
    );
    expect(db.writes).toEqual([]);
  });

  it("refuse un envoi dont le contenu a changé après l'aperçu, avant toute écriture", async () => {
    const { fingerprint } = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input: content,
    });
    await expect(
      runAdminInformationAgentAction({
        auth: ADMIN,
        input: {
          action: "approve_and_send",
          approvalConfirmed: true,
          ...content,
          bodyText: `${content.bodyText}\n\nPhrase ajoutée après l'aperçu.`,
          previewFingerprint: fingerprint!,
        },
      }),
    ).rejects.toThrow("depuis l’aperçu");
    expect(db.writes).toEqual([]);
    expect(supabaseAdmin.rpc).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("refuse une adresse saisie à la main sans page publique d'origine", async () => {
    const input = { ...content, recipientEmail: "trouvee@example.test" };
    const { fingerprint } = await previewAdminInformationAgentMission({ auth: ADMIN, input });
    await expect(
      runAdminInformationAgentAction({
        auth: ADMIN,
        input: {
          action: "approve_and_send",
          approvalConfirmed: true,
          ...input,
          previewFingerprint: fingerprint!,
        },
      }),
    ).rejects.toThrow(INFORMATION_AGENT_ORIGIN_REQUIRED_MESSAGE);
    expect(db.writes).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuse un envoi à un contact désinscrit même avec un aperçu valide", async () => {
    db.contacts.push({
      normalized_email: "cabinet@example.test",
      scope_sale_id: null,
      opposition_status: "opposed",
      bounce_status: "none",
    });
    const { fingerprint } = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input: content,
    });
    await expect(
      runAdminInformationAgentAction({
        auth: ADMIN,
        input: {
          action: "approve_and_send",
          approvalConfirmed: true,
          ...content,
          previewFingerprint: fingerprint!,
        },
      }),
    ).rejects.toThrow("opposé");
    expect(db.writes).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("nomme l'annuaire officiel et signale la recherche automatique quand l'agent a trouvé l'adresse", async () => {
    vi.stubEnv("INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED", "true");
    db.contacts = [
      {
        normalized_email: "cabinet@example.test",
        scope_sale_id: SALE_ID,
        source_kind: "official_directory",
        source_directory_name: "annuaire officiel des commissaires de justice",
        source_name: null,
        source_url: "https://annuaire.commissaire-justice.fr/etude-1",
        observed_at: "2026-10-14T10:00:00Z",
        observed_by: "agent",
        opposition_status: "unknown",
        bounce_status: "none",
      },
    ];
    const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });

    expect(result.blockers).toEqual([]);
    expect(result.addressOrigin.text).toBe(
      "Votre adresse professionnelle figure sur votre fiche publique de l’annuaire officiel des commissaires de justice (https://annuaire.commissaire-justice.fr/etude-1), consultée le 14/10/2026.",
    );
    expect(result.addressOrigin.text).not.toContain("figure dans l’annonce");
    for (const output of [result.preview.html, result.preview.text]) {
      expect(output).toContain("fiche publique de l’annuaire officiel des commissaires de justice");
      expect(output).toContain(
        "Cette adresse a été retrouvée automatiquement par un outil d’Immojudis à partir d’une page publique (voir l’origine ci-dessus). L’outil ne conserve aucune copie de la page : seuls l’adresse, le lien de la page, la date de relevé et le critère de rapprochement utilisé sont enregistrés. Ce message a été relu et validé par un membre de l’équipe avant son envoi.",
      );
    }
  });

  const AUTOMATED_STATEMENT =
    "Cette adresse a été retrouvée automatiquement par un outil d’Immojudis à partir d’une page publique (voir l’origine ci-dessus). L’outil ne conserve aucune copie de la page : seuls l’adresse, le lien de la page, la date de relevé et le critère de rapprochement utilisé sont enregistrés. Ce message a été relu et validé par un membre de l’équipe avant son envoi.";

  const LISTING_STATEMENT =
    "Cette adresse a été retrouvée automatiquement par un outil d’Immojudis à partir d’une annonce publique déjà enregistrée par Immojudis (voir l’origine ci-dessus). L’outil ne conserve aucune copie de la page : seuls l’adresse, le lien de la page, la date de relevé et le critère de rapprochement utilisé sont enregistrés. Ce message a été relu et validé par un membre de l’équipe avant son envoi.";

  it("recherche niveau 1, source A : libellé « autre annonce » et mention de la recherche automatique", async () => {
    vi.stubEnv("INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED", "true");
    db.contacts = [
      {
        normalized_email: "cabinet@example.test",
        scope_sale_id: SALE_ID,
        source_kind: "other_listing",
        source_name: "licitor",
        source_url: "https://www.licitor.com/annonce/2.html",
        observed_at: "2026-10-14T10:00:00Z",
        observed_by: "agent",
        opposition_status: "unknown",
        bounce_status: "none",
      },
    ];
    const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });

    expect(result.blockers).toEqual([]);
    expect(result.addressOrigin).toEqual({
      text: "Votre adresse professionnelle figure dans une autre annonce publique de vente qui vous mentionne comme interlocuteur, sur Licitor (https://www.licitor.com/annonce/2.html) ; Immojudis l’a reprise de cette annonce le 14/10/2026.",
      url: "https://www.licitor.com/annonce/2.html",
      automated: true,
      searchSource: "other_listing",
      known: true,
    });
    expect(result.addressOrigin.text).not.toContain("annonce publique de cette vente");
    for (const output of [result.preview.html, result.preview.text]) {
      expect(output).toContain("figure dans une autre annonce publique de vente");
      expect(output).toContain("https://www.licitor.com/annonce/2.html");
      expect(output).toContain(LISTING_STATEMENT);
      expect(output).not.toContain("à partir d’une page publique");
    }
  });

  it("recherche niveau 1, source B : libellé « site du cabinet » et mention de la recherche automatique", async () => {
    vi.stubEnv("INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED", "true");
    db.contacts = [
      {
        normalized_email: "cabinet@example.test",
        scope_sale_id: SALE_ID,
        source_kind: "firm_website",
        source_name: null,
        source_url: "https://www.cabinet-dupont.test/contact",
        observed_at: "2026-10-14T10:00:00Z",
        observed_by: "agent",
        opposition_status: "unknown",
        bounce_status: "none",
      },
    ];
    const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });

    expect(result.blockers).toEqual([]);
    expect(result.addressOrigin).toEqual({
      text: "Votre adresse professionnelle figure sur le site de votre cabinet ou de votre étude (https://www.cabinet-dupont.test/contact), consulté le 14/10/2026.",
      url: "https://www.cabinet-dupont.test/contact",
      automated: true,
      searchSource: "firm_website",
      known: true,
    });
    for (const output of [result.preview.html, result.preview.text]) {
      expect(output).toContain("figure sur le site de votre cabinet ou de votre étude");
      expect(output).toContain("https://www.cabinet-dupont.test/contact");
      expect(output).toContain(AUTOMATED_STATEMENT);
      expect(output).toContain("Immojudis SAS");
    }
  });

  it("une adresse trouvée par l'agent sans lien exact n'est pas acceptée (autre annonce, site)", async () => {
    vi.stubEnv("INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED", "true");
    for (const source_kind of ["other_listing", "firm_website"]) {
      db.contacts = [
        {
          normalized_email: "cabinet@example.test",
          scope_sale_id: SALE_ID,
          source_kind,
          source_url: null,
          observed_at: "2026-10-14T10:00:00Z",
          observed_by: "agent",
          opposition_status: "unknown",
          bounce_status: "none",
        },
      ];
      const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });
      expect(result.addressOrigin.known, source_kind).toBe(false);
      expect(result.blockers).toContain(INFORMATION_AGENT_ORIGIN_REQUIRED_MESSAGE);
    }
  });

  describe("adresse retrouvée par l'agent : l'origine vient du seul registre", () => {
    const MISSING =
      "L’adresse retrouvée par la recherche automatique n’a plus de ligne de registre de l’agent";
    const asAgentFound = () => {
      db.mission = {
        ...db.mission,
        metadata: {
          ...(db.mission.metadata as Record<string, unknown>),
          contact_discovery: { method: "agent_search_firm_website" },
        },
      };
    };
    const manualUrl = "https://cabinet-dupont.example.test/contact";

    beforeEach(() => {
      vi.stubEnv("INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED", "true");
      asAgentFound();
    });

    it("sans ligne de registre, une URL saisie à la main ne remplace pas l'origine", async () => {
      db.contacts = [];
      const result = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input: { ...content, recipientOriginUrl: manualUrl },
      });
      expect(result.addressOrigin.known).toBe(false);
      expect(result.blockers).toContain(INFORMATION_AGENT_ORIGIN_REQUIRED_MESSAGE);
      expect(result.blockers.join(" ")).toContain(MISSING);
    });

    it("une ligne de saisie d'administrateur ne remplace pas non plus la ligne de l'agent", async () => {
      db.contacts = [
        {
          normalized_email: "cabinet@example.test",
          scope_sale_id: SALE_ID,
          source_kind: "admin_entry",
          source_url: manualUrl,
          observed_at: "2026-10-14T10:00:00Z",
          observed_by: "admin",
          opposition_status: "unknown",
          bounce_status: "none",
        },
      ];
      const result = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input: { ...content, recipientOriginUrl: manualUrl },
      });
      expect(result.blockers.join(" ")).toContain(MISSING);
    });

    it("refuse l'envoi dans les deux cas, sans rien écrire", async () => {
      db.contacts = [];
      const { fingerprint } = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input: { ...content, recipientOriginUrl: manualUrl },
      });
      await expect(
        runAdminInformationAgentAction({
          auth: ADMIN,
          input: {
            action: "approve_and_send",
            approvalConfirmed: true,
            ...content,
            recipientOriginUrl: manualUrl,
            previewFingerprint: fingerprint!,
          },
        }),
      ).rejects.toThrow(INFORMATION_AGENT_ORIGIN_REQUIRED_MESSAGE);
      expect(db.writes).toEqual([]);
      expect(send).not.toHaveBeenCalled();

      db.contacts = [
        {
          normalized_email: "cabinet@example.test",
          scope_sale_id: SALE_ID,
          source_kind: "admin_entry",
          source_url: manualUrl,
          observed_at: "2026-10-14T10:00:00Z",
          observed_by: "admin",
          opposition_status: "unknown",
          bounce_status: "none",
        },
      ];
      await expect(
        runAdminInformationAgentAction({
          auth: ADMIN,
          input: {
            action: "approve_and_send",
            approvalConfirmed: true,
            ...content,
            recipientOriginUrl: manualUrl,
            previewFingerprint: fingerprint!,
          },
        }),
      ).rejects.toThrow(MISSING);
      expect(db.writes).toEqual([]);
    });

    it("avec sa ligne de registre, l'aperçu est valable (source agent, mention de la recherche)", async () => {
      db.contacts = [
        {
          normalized_email: "cabinet@example.test",
          scope_sale_id: SALE_ID,
          source_kind: "firm_website",
          source_url: "https://www.cabinet-dupont.test/contact",
          observed_at: "2026-10-14T10:00:00Z",
          observed_by: "agent",
          opposition_status: "unknown",
          bounce_status: "none",
        },
      ];
      const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });
      expect(result.blockers).toEqual([]);
      expect(result.addressOrigin.automated).toBe(true);
    });

    it("un destinataire modifié par l'administrateur suit la voie ordinaire (page publique saisie)", async () => {
      db.contacts = [];
      const result = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input: {
          ...content,
          recipientEmail: "autre@example.test",
          recipientOriginUrl: manualUrl,
        },
      });
      expect(result.blockers.join(" ")).not.toContain(MISSING);
      expect(result.addressOrigin.known).toBe(true);
    });
  });

  describe("interrupteur de la recherche automatique d'adresse", () => {
    const SWITCH_OFF =
      "La recherche automatique d’adresse est désactivée : cette adresse ne peut pas être utilisée pour un envoi.";
    const agentRow = (source_kind: string, extra: Record<string, unknown> = {}) => ({
      normalized_email: "cabinet@example.test",
      scope_sale_id: SALE_ID,
      source_kind,
      source_name: null,
      source_url: "https://www.cabinet-dupont.test/contact",
      observed_at: "2026-10-14T10:00:00Z",
      observed_by: "agent",
      opposition_status: "unknown",
      bounce_status: "none",
      ...extra,
    });

    it.each([undefined, "", "false", "TRUE", "1", "true "])(
      "bloque l'aperçu d'une adresse trouvée par l'agent quand la variable vaut %j",
      async (value) => {
        if (value !== undefined) vi.stubEnv("INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED", value);
        for (const kind of ["other_listing", "firm_website", "official_directory"]) {
          db.contacts = [
            agentRow(
              kind,
              kind === "official_directory"
                ? { source_directory_name: "annuaire du barreau de Lyon" }
                : {},
            ),
          ];
          const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });
          expect(result.blockers, kind).toContain(SWITCH_OFF);
        }
      },
    );

    it("n'affecte ni l'annonce de la vente ni une adresse saisie par un administrateur", async () => {
      // Interrupteur absent : annonce de la vente (beforeEach) et saisie manuelle restent possibles.
      const listing = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });
      expect(listing.blockers).not.toContain(SWITCH_OFF);
      db.contacts = [];
      const manual = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input: { ...content, recipientOriginUrl: "https://cabinet-dupont.example.test/contact" },
      });
      expect(manual.blockers).not.toContain(SWITCH_OFF);
      db.contacts = [agentRow("admin_entry", { observed_by: "admin" })];
      const admin = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });
      expect(admin.blockers).not.toContain(SWITCH_OFF);
    });

    it("n'ajoute aucun motif quand l'interrupteur vaut exactement `true`", async () => {
      vi.stubEnv("INFORMATION_AGENT_ADDRESS_SEARCH_ENABLED", "true");
      db.contacts = [agentRow("firm_website")];
      const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });
      expect(result.blockers).toEqual([]);
    });

    it("refuse aussi l'envoi d'une adresse trouvée par l'agent, même avec un aperçu valide", async () => {
      db.contacts = [agentRow("other_listing", { source_name: "licitor" })];
      const { fingerprint } = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input: content,
      });
      await expect(
        runAdminInformationAgentAction({
          auth: ADMIN,
          input: {
            action: "approve_and_send",
            approvalConfirmed: true,
            ...content,
            previewFingerprint: fingerprint!,
          },
        }),
      ).rejects.toThrow(SWITCH_OFF);
      expect(db.writes).toEqual([]);
      expect(send).not.toHaveBeenCalled();
    });
  });

  it("n'accepte pas pour un annuaire une adresse sans lien exact", async () => {
    db.contacts = [
      {
        normalized_email: "cabinet@example.test",
        scope_sale_id: SALE_ID,
        source_kind: "official_directory",
        source_directory_name: "annuaire du barreau de Lyon",
        source_url: null,
        observed_at: "2026-10-14T10:00:00Z",
        observed_by: "agent",
        opposition_status: "unknown",
        bounce_status: "none",
      },
    ];
    const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });
    expect(result.addressOrigin.known).toBe(false);
    expect(result.blockers).toContain(INFORMATION_AGENT_ORIGIN_REQUIRED_MESSAGE);
  });

  it("date une adresse saisie à la main du brouillon et cite la page indiquée", async () => {
    db.contacts = [];
    const result = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input: { ...content, recipientOriginUrl: "https://cabinet-dupont.example.test/contact" },
    });
    expect(result.blockers).toEqual([]);
    expect(result.addressOrigin.text).toBe(
      "Votre adresse professionnelle a été relevée par un membre de l’équipe Immojudis sur une page publique (https://cabinet-dupont.example.test/contact), le 13/10/2026.",
    );
    expect(result.addressOrigin.automated).toBe(false);
    expect(result.preview.text).not.toContain("retrouvée automatiquement");
  });

  it("relit la vente : bloque un brouillon devenu inexact ou sans objet", async () => {
    const future = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
    db.mission = {
      ...db.mission,
      sale_snapshot: { sale_date: future, starting_price_eur: 85000 },
    };
    db.sale = { status: "active", sale_date: future, starting_price_eur: 85000 };
    expect(
      (await previewAdminInformationAgentMission({ auth: ADMIN, input: content })).blockers,
    ).toEqual([]);

    db.sale = { status: "active", sale_date: future, starting_price_eur: 95000 };
    expect(
      (await previewAdminInformationAgentMission({ auth: ADMIN, input: content })).blockers,
    ).toContain(
      "La vente a changé depuis la préparation du brouillon (la mise à prix) : régénérez le brouillon pour que le message reste exact.",
    );

    db.sale = { status: "withdrawn", sale_date: future, starting_price_eur: 85000 };
    expect(
      (await previewAdminInformationAgentMission({ auth: ADMIN, input: content })).blockers.join(
        " ",
      ),
    ).toContain("n’est plus disponible");

    db.sale = { status: "active", sale_date: "2026-01-10T10:00:00Z", starting_price_eur: 85000 };
    expect(
      (await previewAdminInformationAgentMission({ auth: ADMIN, input: content })).blockers.join(
        " ",
      ),
    ).toContain("date annoncée de la vente est passée");
  });

  it("brouillon préparé avant la règle des deux questions : à régénérer, jamais envoyé", async () => {
    const draft = db.mission;
    const outdated = async (question_keys: string[], metadata = draft.metadata) => {
      db.mission = { ...draft, question_keys, metadata };
      const { blockers } = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input: content,
      });
      return blockers.includes(INFORMATION_AGENT_OUTDATED_QUESTIONS_MESSAGE);
    };
    expect(await outdated(["surface", "occupancy"])).toBe(false);
    expect(await outdated(["surface", "photos"])).toBe(true);
    // Envoi « à vérifier » : l'email est peut-être parti, seul son renvoi à l'identique évite un doublon.
    const unverified = { ...(draft.metadata as object), send_outcome: "unverified" };
    expect(await outdated(["surface", "occupancy", "visit"], unverified)).toBe(false);

    expect(await outdated(["surface", "occupancy", "visit"])).toBe(true);
    const { fingerprint } = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input: content,
    });
    await expect(
      runAdminInformationAgentAction({
        auth: ADMIN,
        input: {
          action: "approve_and_send",
          approvalConfirmed: true,
          ...content,
          previewFingerprint: fingerprint!,
        },
      }),
    ).rejects.toThrow(INFORMATION_AGENT_OUTDATED_QUESTIONS_MESSAGE);
    expect(db.writes).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  describe("identité à contrôler et envoi « à vérifier »", () => {
    const sendAs = async (input: typeof content) => {
      const { blockers, fingerprint } = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input,
      });
      const sending = runAdminInformationAgentAction({
        auth: ADMIN,
        input: {
          action: "approve_and_send",
          approvalConfirmed: true,
          ...input,
          previewFingerprint: fingerprint!,
        },
      });
      return { blockers, sending };
    };
    const withMetadata = (metadata: object) => {
      db.mission = { ...db.mission, metadata: { ...(db.mission.metadata as object), ...metadata } };
    };
    const identity = { role: "lawyer", bar: "Bordeaux", city: "Bordeaux" };

    it.each([
      ["sans identité", undefined],
      ["sans l'identité de l'annonce", { ...identity, lawyer_names: [] }],
      ["sans les avocats de l'annonce", { ...identity, listing: null }],
    ])("brouillon %s : à régénérer, jamais envoyé", async (_label, contact_identity) => {
      withMetadata({ contact_identity });
      const { blockers, sending } = await sendAs(content);
      expect(blockers).toEqual([INFORMATION_AGENT_OUTDATED_TEMPLATE_MESSAGE]);
      await expect(sending).rejects.toThrow(INFORMATION_AGENT_OUTDATED_TEMPLATE_MESSAGE);
      expect(db.writes).toEqual([]);
      // Un envoi « à vérifier » n'est pas un brouillon : il se reprend à l'identique.
      withMetadata({ send_outcome: "unverified" });
      const { blockers: retried } = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input: content,
      });
      expect(retried).toEqual([]);
    });

    it("adresse remplacée sans nom : l'avocat de la vente, opposé ailleurs, ne reçoit rien", async () => {
      withMetadata({
        contact_identity: { ...identity, listing: null, lawyer_names: ["Maître Paul Martin"] },
      });
      db.identityOppositions = [{ identity_key: "lawyer|bordeaux|martin paul" }];
      const { blockers, sending } = await sendAs({
        ...content,
        recipientEmail: "pmartin@lexcabinet.fr",
        recipientName: "",
      });
      expect(blockers).toContain(INFORMATION_AGENT_IDENTITY_OPPOSED_MESSAGE);
      await expect(sending).rejects.toThrow(INFORMATION_AGENT_IDENTITY_OPPOSED_MESSAGE);
      expect(db.writes).toEqual([]);
    });

    it("envoi « à vérifier » : l'adresse ne change pas", async () => {
      db.mission = { ...db.mission, status: "failed" };
      withMetadata({
        send_outcome: "unverified",
        last_send_attempt_at: new Date(Date.now() - 3_600_000).toISOString(),
      });
      const { blockers, sending } = await sendAs({
        ...content,
        recipientEmail: "jean.dupont@example.test",
      });
      expect(blockers).toContain(INFORMATION_AGENT_UNVERIFIED_ADDRESS_MESSAGE);
      await expect(sending).rejects.toThrow(INFORMATION_AGENT_UNVERIFIED_ADDRESS_MESSAGE);
      expect(db.writes).toEqual([]);
      expect(send).not.toHaveBeenCalled();
      const same = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input: { ...content, recipientEmail: "Cabinet@Example.test" },
      });
      expect(same.blockers).not.toContain(INFORMATION_AGENT_UNVERIFIED_ADDRESS_MESSAGE);
    });
  });

  it("vente que le site ne montre pas : l'aperçu la bloque, l'envoi est refusé, la demande n'est pas annulée", async () => {
    const { fingerprint } = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input: content,
    });
    db.sale = {
      status: "upcoming",
      sale_date: null,
      starting_price_eur: null,
      catalogue_quarantined: true,
    };
    expect(
      (await previewAdminInformationAgentMission({ auth: ADMIN, input: content })).blockers,
    ).toEqual([INFORMATION_AGENT_SALE_HIDDEN_MESSAGE]);
    await expect(
      runAdminInformationAgentAction({
        auth: ADMIN,
        input: {
          ...content,
          action: "approve_and_send",
          approvalConfirmed: true,
          previewFingerprint: fingerprint!,
        },
      }),
    ).rejects.toThrow(INFORMATION_AGENT_SALE_HIDDEN_MESSAGE);
    expect(send).not.toHaveBeenCalled();
    expect(db.writes).toEqual([]);
  });

  it("bloque l'aperçu et l'envoi d'un message dont toutes les questions ont été retirées", async () => {
    const input = {
      ...content,
      bodyText: "Bonjour Maître Jean Dupont,\n\nPourriez-vous nous préciser les points suivants ?",
    };
    const { blockers, fingerprint } = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input,
    });
    expect(blockers).toContain(INFORMATION_AGENT_NO_QUESTION_MESSAGE);
    await expect(
      runAdminInformationAgentAction({
        auth: ADMIN,
        input: {
          action: "approve_and_send",
          approvalConfirmed: true,
          ...input,
          previewFingerprint: fingerprint!,
        },
      }),
    ).rejects.toThrow("aucune question");
  });

  it("n'est pas bloqué par un mot du titre de l'annonce, mais l'est par le même mot ajouté au texte", async () => {
    const title = "Local commercial avec parking partenaire";
    db.mission = { ...db.mission, sale_snapshot: { title, city: "Bordeaux" } };
    const input = {
      ...content,
      subject: `${title} à Bordeaux, audience du 14/11/2026 : vérification de l’annonce`,
      bodyText: `Bonjour,\n\nRéférence de l’annonce : ${title} — 33000 Bordeaux\n\n- Le bien est-il libre ?`,
    };
    expect(
      (await previewAdminInformationAgentMission({ auth: ADMIN, input })).blockers.join(" "),
    ).not.toContain("mention commerciale");

    const promoted = { ...input, bodyText: `${input.bodyText}\n\nDécouvrez nos partenaires.` };
    expect(
      (await previewAdminInformationAgentMission({ auth: ADMIN, input: promoted })).blockers.join(
        " ",
      ),
    ).toContain("mention commerciale");
  });

  it("bloque l'aperçu quand le texte contient une mention commerciale", async () => {
    const result = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input: {
        ...content,
        bodyText: `${content.bodyText}\n\nCréez un compte sur Immojudis pour une mise en avant de vos ventes.`,
      },
    });
    expect(result.blockers.join(" ")).toContain("aucune mention commerciale");
  });

  it("refuse l'envoi d'un texte commercial même avec un aperçu valide", async () => {
    const input = {
      ...content,
      bodyText: `${content.bodyText}\n\nDécouvrez nos offres : https://immojudis.example/offres`,
    };
    const { fingerprint } = await previewAdminInformationAgentMission({ auth: ADMIN, input });
    await expect(
      runAdminInformationAgentAction({
        auth: ADMIN,
        input: {
          action: "approve_and_send",
          approvalConfirmed: true,
          ...input,
          previewFingerprint: fingerprint!,
        },
      }),
    ).rejects.toThrow("aucune mention commerciale");
    expect(db.writes).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("bloque l'aperçu et l'envoi pour un professionnel opposé sous une autre adresse", async () => {
    db.identityOppositions = [{ identity_key: "lawyer|bordeaux|dupont jean" }];
    const result = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input: { ...content, recipientEmail: "nouvelle-adresse@example.test" },
    });
    expect(result.blockers.join(" ")).toContain("s'est opposé à être contacté");

    const { fingerprint } = await previewAdminInformationAgentMission({
      auth: ADMIN,
      input: content,
    });
    await expect(
      runAdminInformationAgentAction({
        auth: ADMIN,
        input: {
          action: "approve_and_send",
          approvalConfirmed: true,
          ...content,
          previewFingerprint: fingerprint!,
        },
      }),
    ).rejects.toThrow("s'est opposé à être contacté");
    expect(db.writes).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuse une adresse de juridiction, de RPVA, de l'Ordre ou technique dans l'aperçu", async () => {
    for (const recipientEmail of [
      "greffe@tj-bordeaux.justice.fr",
      "me@avocat-conseil.fr",
      "carpa@example.test",
      "dpo@cabinet.example.test",
    ]) {
      const result = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input: { ...content, recipientEmail },
      });
      expect(result.blockers.join(" ")).toContain("n’est jamais sollicitée par l’agent");
    }
  });

  it("bloque une adresse saisie dont la page d'origine est un réseau social ou un annuaire exclu", async () => {
    db.contacts = [];
    for (const recipientOriginUrl of [
      "https://www.linkedin.com/in/jean-dupont",
      "https://www.notaires.fr/fr/office/etude-x",
      "https://www.avocatparis.org/annuaire/avocat/1",
    ]) {
      const result = await previewAdminInformationAgentMission({
        auth: ADMIN,
        input: { ...content, recipientOriginUrl },
      });
      expect(result.blockers.join(" ")).toContain("n’est pas une source admise");
    }
  });

  it("refuse l'envoi d'une adresse saisie dont la page d'origine est exclue", async () => {
    db.contacts = [];
    const input = { ...content, recipientOriginUrl: "https://www.facebook.com/cabinet" };
    const { fingerprint } = await previewAdminInformationAgentMission({ auth: ADMIN, input });
    await expect(
      runAdminInformationAgentAction({
        auth: ADMIN,
        input: {
          action: "approve_and_send",
          approvalConfirmed: true,
          ...input,
          previewFingerprint: fingerprint!,
        },
      }),
    ).rejects.toThrow("n’est pas une source admise");
    expect(db.writes).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuse l'envoi sans adresse de contact du responsable de traitement", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "");
    const result = await previewAdminInformationAgentMission({ auth: ADMIN, input: content });
    expect(result.blockers.join(" ")).toContain("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL");
  });
});

describe("avocat connu par un seul mot, sur un domaine au nom de son cabinet", () => {
  const email = "marie@dupont-avocats.fr";
  const firmContent = {
    ...content,
    recipientEmail: email,
    recipientName: "SELARL Dupont",
    bodyText: content.bodyText.replace("Maître Jean Dupont", "Maître"),
  };
  const preview = (input = firmContent) =>
    previewAdminInformationAgentMission({ auth: ADMIN, input });
  let registryRow: Record<string, unknown>;

  beforeEach(() => {
    registryRow = { ...db.contacts[0], normalized_email: email };
    db.contacts = [registryRow];
    db.mission = { ...db.mission, recipient_email: email, recipient_name: "SELARL Dupont" };
  });

  it("le pied promet une opposition pour tout le cabinet, et l'aperçu est valable", async () => {
    const result = await preview();
    expect(result.blockers).toEqual([]);
    expect(result.preview.text).toContain("nous n’écrirons plus à aucune adresse");
  });

  it.each([
    [
      "la clé du domaine",
      "Cette structure",
      () => {
        db.identityOppositions = [{ identity_key: "structure|domain|dupont-avocats.fr" }];
      },
    ],
    [
      "le nom complet d'un avocat du même barreau, depuis une messagerie",
      "Ce professionnel s'est opposé",
      () => {
        db.identityOppositions = [{ identity_key: "lawyer|bordeaux|dupont jean" }];
      },
    ],
    [
      "une adresse d'un sous-domaine",
      "Cette structure",
      () => {
        db.contacts = [
          registryRow,
          {
            normalized_email: "jean@mail.dupont-avocats.fr",
            scope_sale_id: null,
            opposition_status: "opposed",
            bounce_status: "none",
          },
        ];
      },
    ],
    [
      "une autre adresse du domaine",
      "Cette structure",
      () => {
        db.contacts = [
          registryRow,
          {
            normalized_email: "jean@dupont-avocats.fr",
            scope_sale_id: null,
            opposition_status: "opposed",
            bounce_status: "none",
          },
        ];
      },
    ],
  ])(
    "opposée par %s : aperçu bloqué, envoi refusé sans rien écrire",
    async (_label, message, oppose) => {
      const { fingerprint } = await preview();
      oppose();
      expect((await preview()).blockers).toEqual([expect.stringContaining(message)]);
      await expect(
        runAdminInformationAgentAction({
          auth: ADMIN,
          input: {
            action: "approve_and_send",
            approvalConfirmed: true,
            ...firmContent,
            previewFingerprint: fingerprint!,
          },
        }),
      ).rejects.toThrow(message);
      expect(db.writes).toEqual([]);
      expect(send).not.toHaveBeenCalled();
    },
  );
});

describe("destinataire notaire ou structure : questions, envoi fermé, pied et opposition", () => {
  const LISTING_URL = "https://annonces.example.test/notaires/vente-1";
  const NOTARY_DISABLED = "Envoi à un notaire fermé";
  const notaryContent = {
    missionId: MISSION_ID,
    recipientEmail: "jean.martin@example.test",
    recipientName: "Jean Martin",
    subject: "Maison à Bordeaux : vérification de l’annonce",
    bodyText: "Bonjour Jean Martin,\n\n- Pouvez-vous confirmer la surface habitable ?",
  };
  const registryRow = (email: string) => ({
    normalized_email: email,
    scope_sale_id: SALE_ID,
    source_kind: "sale_listing",
    source_name: "notaires",
    source_url: LISTING_URL,
    observed_at: "2026-11-10T08:00:00Z",
    observed_by: "agent",
    opposition_status: "unknown",
    bounce_status: "none",
  });

  beforeEach(() => {
    db.contacts = [registryRow("jean.martin@example.test")];
    db.mission = {
      ...db.mission,
      recipient_email: "jean.martin@example.test",
      recipient_kind: "source_contact",
      recipient_name: "Jean Martin",
      question_keys: ["surface", "visit"],
      sale_snapshot: { title: "Maison à Bordeaux" },
      metadata: {
        contact_identity: {
          listing: null,
          lawyer_names: [],
          role: "notary",
          bar: null,
          city: "Bordeaux",
          structure_kind: "notary_office",
          address_kind: "nominative",
          office_code: "33001",
          sale_office_code: "33001",
        },
        contact_discovery: { selected_email: "jean.martin@example.test" },
        question_audience: "notary",
        recipient_template_revision: "revision",
      },
    };
  });

  const preview = (input = notaryContent) =>
    previewAdminInformationAgentMission({ auth: ADMIN, input });
  const sendWith = async (input = notaryContent) => {
    const { fingerprint } = await preview(input);
    return runAdminInformationAgentAction({
      auth: ADMIN,
      input: {
        action: "approve_and_send",
        approvalConfirmed: true,
        ...input,
        previewFingerprint: fingerprint!,
      },
    });
  };

  it("envois aux notaires fermés par défaut : l'aperçu le dit, l'envoi est refusé sans rien écrire", async () => {
    const result = await preview();
    expect(result.blockers).toEqual([expect.stringContaining(NOTARY_DISABLED)]);
    // L'aperçu du texte reste disponible.
    expect(result.preview.text).toContain("Pouvez-vous confirmer la surface habitable ?");
    await expect(sendWith()).rejects.toThrow(NOTARY_DISABLED);
    expect(db.writes).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["false", "1", "TRUE", ""])("réglage « %s » : toujours fermé", async (value) => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", value);
    expect((await preview()).blockers.join(" ")).toContain(NOTARY_DISABLED);
  });

  it("réglage explicite `true` : l'aperçu n'a plus de motif de blocage", async () => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
    expect((await preview()).blockers).toEqual([]);
  });

  it("le pied annonce la reprise sans relecture au notaire établi dont le texte l'annonce, sinon une relecture", async () => {
    const metadata = db.mission.metadata as Record<string, unknown>;
    const REVIEWED = "Notre équipe relit chaque information avant toute mise à jour de la fiche.";
    expect((await preview()).preview.text).toContain(REVIEWED);
    metadata.recipient_template_revision = informationAgentAudienceTemplateFingerprint("notary");
    const { text } = (await preview()).preview;
    expect(text).not.toContain(REVIEWED);
    expect(text).toContain("« Source : notaire, message du [date].");
  });

  it("vente notariale, adresse saisie par l'administrateur (rôle non établi) : fermé de même", async () => {
    db.mission = {
      ...db.mission,
      recipient_kind: "manual_professional",
      metadata: {
        contact_identity: {
          listing: null,
          lawyer_names: [],
          role: null,
          bar: null,
          city: "Bordeaux",
          sale_office_code: "33001",
        },
        contact_discovery: { selected_email: null },
        question_audience: "notary",
        recipient_template_revision: "revision",
      },
    };
    expect((await preview()).blockers.join(" ")).toContain(NOTARY_DISABLED);
    await expect(sendWith()).rejects.toThrow(NOTARY_DISABLED);
  });

  it("un avocat poursuivant n'est pas concerné par ce réglage", async () => {
    db.contacts = [registryRow("jean.dupont@example.test")];
    db.mission = {
      ...db.mission,
      recipient_email: "jean.dupont@example.test",
      recipient_kind: "source_lawyer",
      metadata: {
        contact_identity: {
          listing: null,
          lawyer_names: [],
          role: "lawyer",
          bar: "Bordeaux",
          city: "Bordeaux",
        },
        question_audience: "lawyer",
      },
    };
    const result = await preview({ ...notaryContent, recipientEmail: "jean.dupont@example.test" });
    expect(result.blockers).toEqual([]);
  });

  it("le destinataire du brouillon est relu : une question hors liste bloque l'aperçu et l'envoi", async () => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
    db.mission = { ...db.mission, question_keys: ["surface", "starting_price_eur"] };
    expect((await preview()).blockers).toEqual([
      expect.stringContaining("n'est pas dans la liste admise pour ce type de destinataire"),
    ]);
    await expect(sendWith()).rejects.toThrow(
      "n'est pas dans la liste admise pour ce type de destinataire",
    );
    expect(db.writes).toEqual([]);
  });

  it("un destinataire enregistré que le code ne connaît pas est refusé", async () => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
    db.mission = {
      ...db.mission,
      metadata: { ...(db.mission.metadata as object), question_audience: "tout_le_monde" },
    };
    expect((await preview()).blockers.join(" ")).toContain(
      "Destinataire du brouillon non identifié",
    );
    await expect(sendWith()).rejects.toThrow("Destinataire du brouillon non identifié");
  });

  it.each([
    ["rôle non établi, question admise", "other", ["visit"]],
    ["rôle non établi, question hors liste", "other", ["surface"]],
    ["notaire", "notary", ["visit"]],
  ])(
    "brouillon sans la révision du modèle de son destinataire (%s) : à régénérer",
    async (_label, question_audience, question_keys) => {
      vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
      db.mission = {
        ...db.mission,
        question_keys,
        metadata: {
          ...(db.mission.metadata as object),
          question_audience,
          recipient_template_revision: undefined,
        },
      };
      const message = "Ce brouillon date d’avant une mise à jour : régénérez-le.";
      expect((await preview()).blockers).toEqual([message]);
      await expect(sendWith()).rejects.toThrow(message);
      expect(db.writes).toEqual([]);
    },
  );

  it("lien de dépôt de pièces : à l'avocat seul, ni notaire ni service de l'État", async () => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
    const notary = await preview();
    for (const output of [notary.preview.html, notary.preview.text]) {
      expect(output).not.toContain("l’espace privé de ce dossier");
      expect(output).not.toContain("/contribuer/");
    }
    db.mission = {
      ...db.mission,
      metadata: {
        ...(db.mission.metadata as object),
        question_audience: "state_service",
        recipient_template_revision: "revision",
      },
    };
    db.mission.metadata = {
      ...(db.mission.metadata as object),
      contact_identity: {
        listing: null,
        lawyer_names: [],
        role: "organizer",
        structure_kind: "state_service",
        city: "Bordeaux",
      },
    };
    expect((await preview()).preview.text).not.toContain("l’espace privé de ce dossier");
  });

  it("adresse nominative : pied de la personne, sans portée de structure", async () => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
    const { preview: shown } = await preview();
    expect(shown.text).toContain("votre nom, votre fonction, votre adresse professionnelle");
    expect(shown.text).toContain("Votre adresse professionnelle figure dans l’annonce publique");
    expect(shown.text).not.toContain("aucune adresse de cette structure");
  });

  /** Brouillon à l'adresse générique d'une étude, sans nom de personne. */
  const genericNotary = (email: string, identity: Record<string, unknown> = {}) => {
    db.contacts = [registryRow(email)];
    db.mission = {
      ...db.mission,
      recipient_email: email,
      recipient_name: null,
      metadata: {
        contact_identity: {
          listing: null,
          lawyer_names: [],
          role: "notary",
          city: "Bordeaux",
          structure_kind: "notary_office",
          address_kind: "generic",
          ...identity,
        },
        contact_discovery: { selected_email: email },
        question_audience: "notary",
        recipient_template_revision: "revision",
      },
    };
    return {
      ...notaryContent,
      recipientEmail: email,
      recipientName: "",
      bodyText: "Madame, Monsieur,\n\n- Pouvez-vous confirmer la surface habitable ?",
    };
  };

  it("adresse générique sans personne nommée : pied « structure » avec le mot de la structure", async () => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
    const input = genericNotary("etude@example.test", {
      office_code: "33001",
      sale_office_code: "33001",
    });
    const result = await preview(input);
    expect(result.blockers).toEqual([]);
    for (const output of [result.preview.html, result.preview.text]) {
      expect(output).toContain(
        "l’adresse de contact de votre étude et, si vous répondez, le nom, la fonction et les coordonnées de la personne qui répond, ainsi que nos échanges.",
      );
      expect(output).toContain(
        "L’adresse de contact de votre étude figure dans l’annonce publique de cette vente sur",
      );
      expect(output).not.toContain("Votre adresse professionnelle figure");
      expect(output).not.toContain("votre nom, votre fonction, votre adresse professionnelle");
      expect(output).toContain(
        "Si vous vous opposez depuis l’adresse de contact de votre étude, nous n’écrirons plus à aucune adresse de cette étude.",
      );
      // Un seul mot pour la structure : ni « cabinet » ni « service » dans le pied d'une étude.
      expect(output).not.toMatch(/votre cabinet|votre service|de ce cabinet|de ce service/);
    }
    // Phrase complète, avec la source, le lien et la date de consultation (le HTML met le lien en forme).
    expect(result.addressOrigin).toMatchObject({
      structureAddress: "notary_office",
      text: `L’adresse de contact de votre étude figure dans l’annonce publique de cette vente sur Immobilier.notaires (${LISTING_URL}), consultée le 10/11/2026.`,
    });
  });

  it("adresse générique portant un nom de personne : pied ordinaire, plus la portée de l'opposition", async () => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
    const input = genericNotary("etude@example.test", { office_code: "33001" });
    const named = await preview({ ...input, recipientName: "Me Jean Martin" });
    expect(named.addressOrigin.structureAddress).toBeUndefined();
    expect(named.preview.text).toContain(
      "votre nom, votre fonction, votre adresse professionnelle",
    );
    expect(named.preview.text).toContain("Votre adresse professionnelle figure dans l’annonce");
    expect(named.preview.text).not.toContain("si vous répondez, le nom, la fonction");
    // Personne nommée, clé de l'office qui tient : toute l'étude (juridique-rgpd du 14/11/2026, ronde 3).
    expect(named.preview.text).toContain(
      "Si vous vous opposez depuis l’adresse de contact de votre étude, nous n’écrirons plus à aucune adresse de cette étude.",
    );
  });

  it("brouillon sans destinataire enregistré (antérieur à ce lot) : aperçu et envoi refusés, à régénérer", async () => {
    // Un brouillon d'avocat d'avant ce lot, comme un brouillon de notaire : rien ne dit à qui il s'adresse.
    db.contacts = [registryRow("jean.dupont@example.test")];
    db.mission = {
      ...db.mission,
      recipient_email: "jean.dupont@example.test",
      recipient_kind: "source_lawyer",
      metadata: {
        contact_identity: {
          listing: null,
          lawyer_names: [],
          role: "lawyer",
          bar: "Bordeaux",
          city: "Bordeaux",
        },
      },
    };
    const input = { ...notaryContent, recipientEmail: "jean.dupont@example.test" };
    const regenerate = "régénérez le brouillon avec le bouton";
    expect((await preview(input)).blockers).toEqual([expect.stringContaining(regenerate)]);
    await expect(sendWith(input)).rejects.toThrow(regenerate);
    expect(db.writes).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("adresse en `notaires.fr` : fermé quels que soient le rôle et la vente", async () => {
    // Mission d'avocat sur une vente au tribunal, dont l'administrateur a saisi une adresse du notariat.
    const lawyerMission = () => {
      db.mission = {
        ...db.mission,
        recipient_kind: "source_lawyer",
        metadata: {
          contact_identity: {
            listing: null,
            lawyer_names: [],
            role: "lawyer",
            bar: "Bordeaux",
            city: "Bordeaux",
          },
          question_audience: "lawyer",
        },
      };
    };
    for (const typed of [
      "jean.martin@exemple-fictif.notaires.fr",
      "Jean.Martin@Paris.Exemple-Fictif.Notaires.FR",
    ]) {
      lawyerMission();
      db.contacts = [registryRow(typed.toLowerCase())];
      const input = { ...notaryContent, recipientEmail: typed };
      expect((await preview(input)).blockers.join(" ")).toContain(NOTARY_DISABLED);
      await expect(sendWith(input)).rejects.toThrow(NOTARY_DISABLED);
    }
    // Un domaine voisin n'est pas le domaine du notariat.
    lawyerMission();
    db.contacts = [registryRow("contact@etude-notaires.example.test")];
    const other = await preview({
      ...notaryContent,
      recipientEmail: "contact@etude-notaires.example.test",
    });
    expect(other.blockers).toEqual([]);
    expect(db.writes).toEqual([]);
  });

  it("adresse générique sans structure identifiable (messagerie grand public) : aucune promesse de portée", async () => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
    const result = await preview(genericNotary("etude@gmail.test"));
    expect(result.preview.text).toContain(
      "l’adresse de contact de votre étude et, si vous répondez",
    );
    expect(result.preview.text).not.toContain("nous n’écrirons plus à aucune adresse");
  });

  it("office opposé : une adresse nominative du même office est bloquée à l'aperçu et à l'envoi", async () => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
    db.identityOppositions = [{ identity_key: "structure|office|33001" }];
    expect((await preview()).blockers).toEqual([expect.stringContaining("Cette structure")]);
    await expect(sendWith()).rejects.toThrow("Cette structure");
    expect(db.writes).toEqual([]);
  });

  it("adresse saisie sur un domaine partagé : la clé d'office de la mission est gardée", async () => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
    db.identityOppositions = [{ identity_key: "structure|office|33001" }];
    const typed = "autre.notaire@exemple-fictif.notaires.fr";
    db.contacts = [registryRow(typed)];
    const result = await preview({ ...notaryContent, recipientEmail: typed });
    expect(result.blockers).toEqual([expect.stringContaining("Cette structure")]);
    // Sur un domaine propre, l'adresse saisie est identifiée par son domaine, pas par l'office de la vente.
    db.contacts = [registryRow("contact@autre-etude.example.test")];
    const own = await preview({
      ...notaryContent,
      recipientEmail: "contact@autre-etude.example.test",
    });
    expect(own.blockers).toEqual([]);
  });

  it("domaine opposé : un sous-domaine de la même structure est bloqué", async () => {
    vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
    db.identityOppositions = [{ identity_key: "structure|domain|etude.example.test" }];
    const typed = "jean.martin@bordeaux.etude.example.test";
    db.contacts = [registryRow(typed)];
    db.mission = {
      ...db.mission,
      recipient_email: typed,
      metadata: {
        contact_identity: {
          listing: null,
          lawyer_names: [],
          role: "notary",
          city: "Bordeaux",
          address_kind: "nominative",
        },
        contact_discovery: { selected_email: typed },
        question_audience: "notary",
        recipient_template_revision: "revision",
      },
    };
    const result = await preview({ ...notaryContent, recipientEmail: typed });
    expect(result.blockers).toEqual([expect.stringContaining("Cette structure")]);
  });
});
