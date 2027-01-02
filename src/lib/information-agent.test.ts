import { AdminRequiredError } from "@/lib/api-errors";
import { describe, expect, it, vi } from "vitest";
import { runAdminInformationAgentAction } from "@/lib/information-agent";
import { EMPTIED_MISSION_BODY } from "@/lib/information-agent/schemas";
import { ResendRejectedError } from "@/lib/resend-limits";
import {
  assertInformationAgentCanaryRecipient,
  assertInformationAgentOutboundEnabled,
  informationAgentAppOrigin,
} from "@/lib/information-agent/config";
import { AdminDailyApprovalCapError } from "@/lib/information-agent/approval-cap";
import { AutopilotSendRefusedError } from "@/lib/information-agent/autopilot-send-guard";
import { missionFromRow } from "@/lib/information-agent/mission-store";
import {
  assertUnverifiedSendWithinIdempotencyWindow,
  InformationAgentSentButUnrecordedError,
  InformationAgentUnverifiedSendError,
  omitUnverifiedSendOutcome,
} from "@/lib/information-agent/send";
import {
  buildInformationRequestDraft,
  createAdminInformationAgentDraft,
} from "@/lib/information-agent/draft";
import {
  detectInformationGaps,
  selectDefaultInformationAgentQuestionKeys,
} from "@/lib/information-agent-questions";
import {
  discoverInformationAgentContacts,
  selectInformationAgentContact,
} from "@/lib/information-agent/contact-resolution";
import {
  informationAgentAdminActionSchema,
  informationAgentCreateSchema,
} from "@/lib/information-agent/schemas";
import { informationAgentPreviewFingerprint } from "@/lib/information-agent/message-guards";
import {
  INFORMATION_AGENT_SALE_HIDDEN_MESSAGE,
  withSignature,
} from "@/lib/information-agent/draft-checks";
import { withoutProfessionSuffix } from "@/lib/information-agent/recipient-name";
import {
  THANK_YOU_FOOTER_VERSION,
  THANK_YOU_MIN_PRIVACY_VERSION,
} from "@/lib/information-agent/thank-you-switch";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { AuctionSale } from "@/lib/types";
import { getFactReliabilitiesFromClaims } from "@/lib/fact-reliability";
import { DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE } from "@/lib/information-agent-email-template";

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: vi.fn(), rpc: vi.fn() },
}));

/** Version publiée de la politique de confidentialité, quand un test en suppose une autre. */
const legal = vi.hoisted(() => ({ privacyVersion: null as string | null }));
vi.mock("@/lib/legal-documents", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/legal-documents")>();
  return {
    ...original,
    LEGAL_DOCUMENTS: {
      ...original.LEGAL_DOCUMENTS,
      privacy: {
        ...original.LEGAL_DOCUMENTS.privacy,
        get version() {
          return legal.privacyVersion ?? original.LEGAL_DOCUMENTS.privacy.version;
        },
      },
    },
  };
});

const emailMocks = vi.hoisted(() => ({ sendResendEmail: vi.fn() }));
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PORTAL_SECRET = "portal-secret-that-is-at-least-32-characters-long";

/** Contenu d'envoi accompagné de l'empreinte que seul l'aperçu serveur sait produire. */
function previewed<T extends Parameters<typeof informationAgentPreviewFingerprint>[0]>(
  content: Omit<T, "adminId">,
): Omit<T, "adminId"> & { previewFingerprint: string } {
  const fingerprint = informationAgentPreviewFingerprint({ adminId: ADMIN_ID, ...content } as T, {
    INFORMATION_AGENT_PORTAL_SECRET: PORTAL_SECRET,
  });
  if (!fingerprint) throw new Error("fingerprint unavailable");
  return { ...content, previewFingerprint: fingerprint };
}

vi.mock("@/lib/email-alerts", () => ({ sendResendEmail: emailMocks.sendResendEmail }));

describe("supervised information agent", () => {
  it("uses the configured site origin in staging email links", () => {
    expect(informationAgentAppOrigin({ SITE_URL: "https://immojudis-staging.example" })).toBe(
      "https://immojudis-staging.example",
    );
    expect(informationAgentAppOrigin({})).toBe("https://immojudis.com");
  });

  it("keeps outbound email disabled until it is explicitly enabled", () => {
    expect(() => assertInformationAgentOutboundEnabled({ NODE_ENV: "test" })).toThrow("désactivé");
    expect(() =>
      assertInformationAgentOutboundEnabled({
        NODE_ENV: "test",
        INFORMATION_AGENT_OUTBOUND_ENABLED: "false",
      }),
    ).toThrow("désactivé");
    expect(() =>
      assertInformationAgentOutboundEnabled({
        NODE_ENV: "test",
        INFORMATION_AGENT_OUTBOUND_ENABLED: "true",
      }),
    ).not.toThrow();
  });

  it("limits a provider canary to Resend's delivery test address", () => {
    const canaryEnv = {
      NODE_ENV: "test",
      INFORMATION_AGENT_OUTBOUND_CANARY_ONLY: "true",
    } as NodeJS.ProcessEnv;
    expect(() =>
      assertInformationAgentCanaryRecipient("DELIVERED@resend.dev", canaryEnv),
    ).not.toThrow();
    expect(() => assertInformationAgentCanaryRecipient("contact@example.test", canaryEnv)).toThrow(
      "adresse de test",
    );
    expect(() =>
      assertInformationAgentCanaryRecipient("contact@example.test", { NODE_ENV: "test" }),
    ).toThrow("adresse de test");
    expect(() =>
      assertInformationAgentCanaryRecipient("contact@example.test", {
        NODE_ENV: "test",
        INFORMATION_AGENT_OUTBOUND_CANARY_ONLY: "false",
      }),
    ).not.toThrow();
  });

  it.each([
    ["outbound disabled", "false", "false", "désactivé"],
    ["canary recipient restriction", "true", "true", "adresse de test"],
    ["missing delivery configuration", "true", "false", "Configuration d'envoi"],
  ])(
    "blocks the admin send action before any mutation or network call: %s",
    async (_case, enabled, canaryOnly, expectedError) => {
      const query = {
        select: vi.fn(),
        eq: vi.fn(),
        is: vi.fn(),
        // Opposition de la structure du destinataire (liste d'opposition par identité).
        in: vi.fn(),
        single: vi.fn().mockResolvedValue({
          data: {
            id: "22222222-2222-4222-8222-222222222222",
            status: "draft",
            question_keys: ["documents"],
            metadata: {
              question_audience: "lawyer",
              contact_identity: { listing: null, lawyer_names: [] },
            },
          },
          error: null,
        }),
        then: vi.fn((onFulfilled: (value: { data: never[]; error: null }) => unknown) =>
          Promise.resolve({ data: [], error: null }).then(onFulfilled),
        ),
      };
      query.select.mockReturnValue(query);
      query.eq.mockReturnValue(query);
      query.is.mockReturnValue(query);
      query.in.mockReturnValue(query);
      vi.mocked(supabaseAdmin.from).mockReturnValue(query as never);
      const fetchImpl = vi.fn();
      vi.stubEnv("INFORMATION_AGENT_OUTBOUND_ENABLED", enabled);
      vi.stubEnv("INFORMATION_AGENT_OUTBOUND_CANARY_ONLY", canaryOnly);
      vi.stubEnv("RESEND_API_KEY", "");
      vi.stubEnv("INFORMATION_AGENT_EMAIL_FROM", "");
      vi.stubEnv("ALERT_EMAIL_FROM", "");
      vi.stubEnv("INFORMATION_AGENT_INBOUND_DOMAIN", "");
      vi.stubEnv("INFORMATION_AGENT_PORTAL_SECRET", PORTAL_SECRET);
      vi.mocked(supabaseAdmin.rpc).mockReset();
      emailMocks.sendResendEmail.mockReset();
      try {
        await expect(
          runAdminInformationAgentAction({
            auth: { isAdmin: true, userId: ADMIN_ID } as never,
            input: {
              action: "approve_and_send",
              approvalConfirmed: true,
              ...previewed({
                missionId: "22222222-2222-4222-8222-222222222222",
                recipientEmail: "contact@example.test",
                recipientOriginUrl: "https://annuaire.example.test/contact",
                subject: "Informations complémentaires",
                bodyText:
                  "Bonjour,\n\n- Pourriez-vous nous transmettre les informations du dossier ?",
              }),
            },
            fetchImpl: fetchImpl as typeof fetch,
          }),
        ).rejects.toThrow(expectedError);
        expect(fetchImpl).not.toHaveBeenCalled();
        // Mission, registre des contacts, puis opposition de la structure : trois lectures, aucune écriture.
        expect(supabaseAdmin.from).toHaveBeenCalledTimes(3);
        expect(supabaseAdmin.rpc).not.toHaveBeenCalled();
        expect(emailMocks.sendResendEmail).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
        vi.mocked(supabaseAdmin.from).mockReset();
      }
    },
  );

  it.each([
    "opposition",
    "structure_opposition",
    "structure_opposition_before_provider",
    "sale_hidden_before_provider",
    "sent",
    "sent_after_silence",
    "notary_sent",
    "thank_you_announced",
    "thank_you_not_previewed",
    "thank_you_unreadable_at_send",
    "record_fails",
    "already_sent",
    "approval_cap",
    "autopilot_not_live",
    "court_week_cap",
    "timeout",
    "timeout_again",
    "purged_while_sending",
    "purged_while_sending_timeout",
    "confirmed_timeout",
    "resend_409",
    "resend_502",
    "resend_504",
    "resend_422",
  ] as const)(
    "rechecks the registry and records manual delivery correctly (%s)",
    async (scenario) => {
      const opposition = scenario === "opposition";
      const missionId = "22222222-2222-4222-8222-222222222222";
      const saleId = "11111111-1111-4111-8111-111111111111";
      const caseId = "33333333-3333-4333-8333-333333333333";
      const mission: Record<string, unknown> = {
        id: missionId,
        user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        sale_id: saleId,
        case_id: caseId,
        status: "draft",
        created_at: new Date(Date.now() - 60_000).toISOString(),
        contribution_token_version: 1,
        recipient_kind: "source_contact",
        recipient_email: "cabinet@example.test",
        recipient_name: "Me Dupont",
        reply_to_email: null,
        subject: "Demande de pièces",
        body_text: "Bonjour, pourriez-vous transmettre les pièces du dossier ?",
        question_keys: ["documents"],
        missing_information: ["documents"],
        metadata:
          scenario === "notary_sent"
            ? {
                question_audience: "notary",
                recipient_template_revision: "revision",
                contact_identity: { role: "notary", listing: null, lawyer_names: [] },
              }
            : {
                question_audience: "lawyer",
                contact_identity: { listing: null, lawyer_names: [] },
              },
      };
      // Adresse de l'annonce, admise par le pilote : l'aperçu ou l'envoi décide seul du pied.
      const thankYouOpen = scenario.startsWith("thank_you_");
      if (thankYouOpen) {
        Object.assign(mission, {
          recipient_kind: "source_lawyer",
          recipient_email: "new-contact@example.test",
          metadata: {
            question_audience: "lawyer",
            sale_audience: null,
            contact_identity: {
              role: "lawyer",
              bar: "Bordeaux",
              listing: null,
              lawyer_names: [],
            },
          },
        });
        legal.privacyVersion = THANK_YOU_MIN_PRIVACY_VERSION;
        vi.stubEnv("INFORMATION_AGENT_THANK_YOU_ENABLED", "true");
      }
      // Renvoi dans les 24 heures d'un envoi « à vérifier ».
      const firstAttemptAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
      if (scenario === "timeout_again") {
        Object.assign(mission, {
          status: "failed",
          recipient_email: "new-contact@example.test",
          recipient_kind: "manual_professional",
          metadata: {
            ...(mission.metadata as object),
            send_outcome: "unverified",
            last_send_attempt_at: firstAttemptAt,
          },
        });
      }
      // La structure s'oppose après le premier contrôle (avant l'approbation) : le deuxième contrôle, juste
      // après l'approbation, ou le troisième, juste avant l'appel au fournisseur, doit arrêter l'envoi.
      const structureOppositionFromRead =
        scenario === "structure_opposition"
          ? 1
          : scenario === "structure_opposition_before_provider"
            ? 2
            : null;
      let contactReads = 0;
      // La vente disparaît du site après le premier contrôle, avant l'appel au fournisseur.
      let saleReads = 0;
      const saleHiddenFromRead = scenario === "sale_hidden_before_provider" ? 1 : Infinity;
      const insertedMessages: Record<string, unknown>[] = [];
      const previousSentAt = new Date(Date.now() - 100 * 86_400_000).toISOString();
      // La structure du destinataire s'oppose APRÈS le premier contrôle : seul le contrôle rejoué après
      // l'approbation, avec les clés de la structure, peut encore arrêter l'envoi.
      let oppositionReads = 0;
      const structureKey = "structure|domain|example.test";

      class ApprovalQuery {
        private requested: unknown[] = [];
        private columns = "";
        constructor(private readonly table: string) {}

        select(columns = "") {
          this.columns = columns;
          return this;
        }

        eq() {
          return this;
        }

        is() {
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
        overlaps() {
          return this;
        }

        ilike() {
          return this;
        }

        neq() {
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

        private before: Record<string, unknown> = {};

        update(values: Record<string, unknown>) {
          this.before = { ...mission };
          // Le dossier, tenu ici sur la même ligne, n'existe plus après la purge.
          if (this.table === "information_agent_cases" && mission.case_id === null) return this;
          Object.assign(mission, values);
          return this;
        }

        /** `not(colonne, "is", null)` : une ligne sans cette valeur n'est pas modifiée. */
        not(column: string) {
          if (this.before[column] === null) {
            for (const key of Object.keys(mission)) delete mission[key];
            Object.assign(mission, this.before);
          }
          return this;
        }

        private inserting = false;

        insert(values: Record<string, unknown>) {
          this.inserting = true;
          if (this.table === "information_agent_messages") insertedMessages.push(values);
          return this;
        }

        upsert() {
          return this;
        }

        async single() {
          return {
            data: this.table === "information_agent_missions" ? { ...mission } : null,
            error: null,
          };
        }

        async maybeSingle() {
          if (
            scenario === "thank_you_unreadable_at_send" &&
            this.table === "information_agent_autopilot_settings"
          ) {
            return { data: null, error: { code: "57014", message: "panne" } };
          }
          return {
            data:
              this.table === "auction_sales"
                ? {
                    status: "active",
                    sale_date: null,
                    starting_price_eur: null,
                    catalogue_quarantined: saleReads++ >= saleHiddenFromRead,
                  }
                : null,
            error: null,
          };
        }

        then(onFulfilled: (value: { data: unknown; error: null }) => unknown) {
          const blocked =
            this.table === "information_agent_contacts" && contactReads++ >= 6 && opposition;
          if (
            (scenario === "record_fails" || mission.case_id === null) &&
            this.inserting &&
            this.table === "information_agent_messages"
          ) {
            return Promise.resolve({ data: null, error: new Error("base indisponible") }).then(
              onFulfilled as never,
            );
          }
          const result =
            scenario === "sent_after_silence" &&
            this.table === "information_agent_cases" &&
            this.columns.includes("replied_at")
              ? {
                  data: [{ id: "previous", sent_at: previousSentAt, replied_at: null }],
                  error: null,
                }
              : this.table === "information_agent_contacts"
                ? {
                    data: blocked
                      ? [
                          {
                            scope_sale_id: saleId,
                            opposition_status: "opposed",
                            bounce_status: "none",
                          },
                        ]
                      : thankYouOpen
                        ? [
                            {
                              scope_sale_id: saleId,
                              opposition_status: "none",
                              bounce_status: "none",
                              source_kind: "sale_listing",
                              source_name: "Exemple",
                              observed_at: new Date().toISOString(),
                              metadata: {},
                            },
                          ]
                        : [],
                    error: null,
                  }
                : this.table === "information_agent_identity_oppositions"
                  ? {
                      data:
                        structureOppositionFromRead !== null &&
                        oppositionReads++ >= structureOppositionFromRead &&
                        this.requested.includes(structureKey)
                          ? [{ identity_key: structureKey }]
                          : [],
                      error: null,
                    }
                  : { data: null, error: null };
          return Promise.resolve(result).then(onFulfilled);
        }
      }

      vi.mocked(supabaseAdmin.from).mockReset();
      vi.mocked(supabaseAdmin.rpc).mockReset();
      emailMocks.sendResendEmail.mockReset();
      vi.mocked(supabaseAdmin.from).mockImplementation(
        (table) => new ApprovalQuery(table) as never,
      );
      vi.mocked(supabaseAdmin.rpc).mockImplementation((async (name: string) => {
        if (name === "settle_information_agent_unverified_send") {
          return { data: scenario === "confirmed_timeout", error: null };
        }
        if (name === "approve_information_agent_mission_admin" && scenario === "approval_cap") {
          // Plafond atteint dans la fonction d'approbation (atomique) : son texte n'est jamais repris.
          return { data: null, error: { code: "53400", message: "Plafond de 30 validations" } };
        }
        if (
          name === "approve_information_agent_mission_admin" &&
          scenario === "autopilot_not_live"
        ) {
          // Filet SQL de la garde des missions : pilote coupé entre sa relecture et l'approbation.
          return {
            data: null,
            error: {
              code: "23514",
              message: "Autopilot send refused: the autopilot is not in live mode.",
            },
          };
        }
        if (name === "approve_information_agent_mission_admin" && scenario === "court_week_cap") {
          return {
            data: null,
            error: { code: "23514", message: "Court registry send refused: daily limit reached." },
          };
        }
        if (name === "approve_information_agent_mission_admin") {
          return {
            data: [
              {
                mission_id: missionId,
                case_id: caseId,
                approved_at: new Date().toISOString(),
                should_send: scenario !== "already_sent",
                inbound_token: "44444444-4444-4444-8444-444444444444",
              },
            ],
            error: null,
          };
        }
        return { data: null, error: null };
      }) as never);
      emailMocks.sendResendEmail.mockResolvedValue({ id: "provider-message-id" });
      if (["timeout", "timeout_again", "confirmed_timeout"].includes(scenario)) {
        emailMocks.sendResendEmail.mockRejectedValue(
          Object.assign(new Error("The operation was aborted due to timeout"), {
            name: "TimeoutError",
          }),
        );
      }
      // La vente est purgée pendant l'appel à Resend : la demande est vidée, son dossier supprimé.
      const emptied = {
        sale_id: null,
        case_id: null,
        status: "failed",
        body_text: EMPTIED_MISSION_BODY,
        metadata: { send_outcome: "unverified" },
      };
      if (scenario.startsWith("purged_while_sending")) {
        emailMocks.sendResendEmail.mockImplementation(async () => {
          Object.assign(mission, emptied);
          if (scenario === "purged_while_sending") return { id: "provider-message-id" };
          throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
        });
      }
      if (scenario.startsWith("resend_")) {
        emailMocks.sendResendEmail.mockRejectedValue(
          new ResendRejectedError(Number(scenario.slice("resend_".length)), "motif du prestataire"),
        );
      }
      vi.stubEnv("INFORMATION_AGENT_OUTBOUND_ENABLED", "true");
      vi.stubEnv("INFORMATION_AGENT_OUTBOUND_CANARY_ONLY", "false");
      if (scenario === "notary_sent") vi.stubEnv("INFORMATION_AGENT_NOTARY_SEND_ENABLED", "true");
      vi.stubEnv("RESEND_API_KEY", "test-resend-key");
      vi.stubEnv("INFORMATION_AGENT_EMAIL_FROM", "agent@example.test");
      vi.stubEnv("INFORMATION_AGENT_INBOUND_DOMAIN", "reply.example.test");
      vi.stubEnv(
        "INFORMATION_AGENT_PORTAL_SECRET",
        "portal-secret-that-is-at-least-32-characters-long",
      );
      vi.stubEnv("SITE_URL", "https://immojudis.example");
      vi.stubEnv("NEXT_PUBLIC_LEGAL_ENTITY_NAME", "Immojudis SAS");
      vi.stubEnv("NEXT_PUBLIC_LEGAL_ENTITY_ADDRESS", "1 rue de la Paix, 33000 Bordeaux");
      vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "contact@immojudis.example");

      try {
        const operation = runAdminInformationAgentAction({
          auth: { isAdmin: true, userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } as never,
          input: {
            action: "approve_and_send",
            approvalConfirmed: true,
            ...previewed({
              missionId,
              recipientEmail: "new-contact@example.test",
              // Le pilote exige une identité complète : prénom et nom.
              recipientName: thankYouOpen ? "Me Jeanne Dupont" : "Me Dupont",
              recipientOriginUrl: "https://annuaire.example.test/me-dupont",
              subject: "Demande de pièces",
              bodyText: "Bonjour,\n\n- Pourriez-vous transmettre les pièces du dossier ?",
              thankYouFooterVersion:
                thankYouOpen && scenario !== "thank_you_not_previewed"
                  ? THANK_YOU_FOOTER_VERSION
                  : null,
            }),
          },
        });
        if (structureOppositionFromRead !== null) {
          await expect(operation).rejects.toThrow("Cette structure");
          // Trois lectures de la liste d'opposition au plus tard : aucune après celle qui refuse.
          expect(oppositionReads).toBe(structureOppositionFromRead + 1);
          expect(emailMocks.sendResendEmail).not.toHaveBeenCalled();
          expect(mission.status).toBe("failed");
        } else if (scenario === "sale_hidden_before_provider") {
          await expect(operation).rejects.toThrow(INFORMATION_AGENT_SALE_HIDDEN_MESSAGE);
          expect(emailMocks.sendResendEmail).not.toHaveBeenCalled();
          // Gardée avec son motif, dans un état que « Valider et envoyer » accepte de nouveau.
          expect(mission.status).toBe("failed");
          expect(mission.failure_reason).toBe(INFORMATION_AGENT_SALE_HIDDEN_MESSAGE);
          expect(mission.metadata).not.toHaveProperty("send_outcome");
          return;
        } else if (opposition) {
          await expect(operation).rejects.toThrow("opposé");
          expect(emailMocks.sendResendEmail).not.toHaveBeenCalled();
          expect(mission.status).toBe("failed");
        } else if (scenario === "already_sent") {
          // The shared case was already sent by another mission: say so instead of « updated ».
          await expect(operation).rejects.toThrow("Aucun email n’est parti");
          expect(emailMocks.sendResendEmail).not.toHaveBeenCalled();
          // Le plafond de validations par administrateur et par jour est appliqué dans la fonction d'approbation.
          expect(supabaseAdmin.rpc).toHaveBeenCalledWith(
            "approve_information_agent_mission_admin",
            expect.objectContaining({ p_daily_cap: 30 }),
          );
          return;
        } else if (scenario === "approval_cap") {
          await expect(operation).rejects.toBeInstanceOf(AdminDailyApprovalCapError);
          await expect(operation).rejects.toMatchObject({ status: 409 });
          expect(emailMocks.sendResendEmail).not.toHaveBeenCalled();
          return;
        } else if (scenario === "autopilot_not_live") {
          // Un arrêt, pas une erreur d'API : l'exécuteur du pilote le journalise à part (M3).
          await expect(operation).rejects.toBeInstanceOf(AutopilotSendRefusedError);
          await expect(operation).rejects.toMatchObject({ refusal: "not_live", status: 409 });
          expect(emailMocks.sendResendEmail).not.toHaveBeenCalled();
          return;
        } else if (scenario === "court_week_cap") {
          // Plafond des greffes tenu par la base : un refus clair pour l'administrateur, jamais une erreur interne.
          await expect(operation).rejects.toMatchObject({ status: 409 });
          await expect(operation).rejects.toThrow("moins de 7 jours");
          expect(emailMocks.sendResendEmail).not.toHaveBeenCalled();
          return;
        } else if (scenario === "resend_422") {
          // Refus certain : l'email n'est pas parti, un renvoi reste possible.
          await expect(operation).rejects.toBeInstanceOf(ResendRejectedError);
          expect(mission.status).toBe("failed");
          expect(mission.failure_reason).toBe("motif du prestataire");
          expect(mission.metadata).not.toHaveProperty("send_outcome");
        } else if (scenario.startsWith("timeout") || scenario.startsWith("resend_")) {
          // Pas de réponse, 409 ou panne de Resend : l'email est peut-être parti. Ni « sent », ni un échec
          // ordinaire : la demande est marquée à vérifier (le délai de 30 jours reste tenu).
          await expect(operation).rejects.toBeInstanceOf(InformationAgentUnverifiedSendError);
          expect(emailMocks.sendResendEmail).toHaveBeenCalledOnce();
          expect(emailMocks.sendResendEmail.mock.calls[0][0].idempotencyKey).toBe(
            "immojudis-information-agent-case-33333333-3333-4333-8333-333333333333",
          );
          expect(mission.status).toBe("failed");
          expect(mission.failure_reason).toContain("Envoi à vérifier");
          expect(mission.failure_reason).toContain("immojudis-information-agent-case-");
          expect(mission.metadata).toMatchObject({ send_outcome: "unverified" });
          // La fenêtre de 24 heures part de la première tentative : un renvoi ne la fait pas glisser.
          const { last_send_attempt_at } = mission.metadata as { last_send_attempt_at: string };
          expect(last_send_attempt_at === firstAttemptAt).toBe(scenario === "timeout_again");
          // Resend rendra le dossier avec ses évènements : la demande pourra être confirmée sans personne.
          expect(emailMocks.sendResendEmail.mock.calls[0][0].message.tags).toEqual([
            { name: "information_agent_case", value: caseId },
          ]);
          expect(supabaseAdmin.rpc).toHaveBeenCalledWith(
            "settle_information_agent_unverified_send",
            { p_case_id: caseId },
          );
        } else if (scenario === "confirmed_timeout") {
          // Resend avait déjà annoncé ce message : ni erreur, ni vérification demandée, un seul envoi.
          await operation;
          expect(emailMocks.sendResendEmail).toHaveBeenCalledOnce();
          expect(mission.reply_to_email).toContain("@reply.example.test");
        } else if (scenario.startsWith("purged_while_sending")) {
          // Ni réécriture de la demande vidée, ni second envoi ; l'erreur rendue reste celle de l'envoi.
          await expect(operation).rejects.toBeInstanceOf(
            scenario === "purged_while_sending"
              ? InformationAgentSentButUnrecordedError
              : InformationAgentUnverifiedSendError,
          );
          expect(emailMocks.sendResendEmail).toHaveBeenCalledOnce();
          expect(mission).toMatchObject(emptied);
          expect(mission.metadata).toEqual(emptied.metadata);
          return;
        } else if (scenario === "record_fails") {
          // Resend accepted the email: the mission stays sent, so no retry and the cooldown holds.
          await expect(operation).rejects.toBeInstanceOf(InformationAgentSentButUnrecordedError);
          expect(emailMocks.sendResendEmail).toHaveBeenCalledOnce();
          expect(mission.status).toBe("sent");
          expect(mission.provider_message_id).toBe("provider-message-id");
          expect(mission.failure_reason).toContain("enregistrement incomplet");
        } else {
          await operation;
          expect(emailMocks.sendResendEmail).toHaveBeenCalledOnce();
          expect(mission.status).toBe("sent");
          expect((mission.metadata as Record<string, unknown>).follows_silence).toBe(
            scenario === "sent_after_silence" ? true : undefined,
          );
          // Le message sortant garde le prestataire d'IA nommé dans son pied (défaut : Anthropic).
          expect(insertedMessages).toHaveLength(1);
          expect(insertedMessages[0]).toMatchObject({
            direction: "outbound",
            metadata: { ai_provider_id: "anthropic", announced_reply_pause_days: 7 },
          });
          // Pied qui annonce le remerciement : sa version est inscrite avec le message, sinon rien ne l'est.
          const announced = scenario === "thank_you_announced";
          const metadata = insertedMessages[0]!.metadata as Record<string, unknown>;
          expect("thank_you_footer_version" in metadata).toBe(announced);
          // Adresse saisie par l'équipe : aucun type établi, sa réponse attend une relecture.
          expect(metadata.established_recipient_type).toBe(thankYouOpen ? "lawyer" : undefined);
          expect(
            emailMocks.sendResendEmail.mock.calls[0][0].message.text.includes(
              "un message automatique de remerciement",
            ),
          ).toBe(announced);
          expect(emailMocks.sendResendEmail.mock.calls[0][0].message.text).toContain("Anthropic (");
          expect(mission.reply_to_email).toBe(
            "enquete+44444444-4444-4444-8444-444444444444@reply.example.test",
          );
          expect(emailMocks.sendResendEmail.mock.calls[0][0].message).toMatchObject({
            to: "new-contact@example.test",
            replyTo: mission.reply_to_email,
            text: expect.stringContaining("Responsable de traitement"),
          });
          const sent = emailMocks.sendResendEmail.mock.calls[0][0].message.text as string;
          const html = emailMocks.sendResendEmail.mock.calls[0][0].message.html as string;
          if (scenario === "notary_sent") {
            // Message réellement envoyé à un notaire : aucune invitation à déposer des pièces.
            for (const output of [sent, html]) {
              expect(output).not.toContain("l’espace privé de ce dossier");
              expect(output).not.toContain("/contribuer/");
            }
          } else {
            expect(sent).toContain("Vous pouvez aussi répondre dans l’espace privé de ce dossier");
            expect(html).toContain("/contribuer/");
          }
          expect(sent).toContain("Immojudis SAS");
          expect(sent).toContain("https://immojudis.example/privacy");
          expect(sent).toContain("https://immojudis.example/api/information-agent/opt-out?e=");
          // Origine de l'adresse citée avec son lien ; aucune invitation à créer un compte.
          expect(sent).toContain(
            thankYouOpen
              ? "figure dans l’annonce publique de cette vente sur Exemple"
              : "relevée par un membre de l’équipe Immojudis sur une page publique (https://annuaire.example.test/me-dupont)",
          );
          expect(sent).not.toContain("compte professionnel");
          expect(sent).not.toContain("mode=professional");
          expect(sent).not.toContain("service professionnel");
          expect(emailMocks.sendResendEmail.mock.calls[0][0].message).toMatchObject({
            unsubscribeUrl: expect.stringContaining("/api/information-agent/opt-out?e="),
            oneClickUnsubscribe: true,
          });
          expect(mission.metadata).toMatchObject({
            recipient_origin_url: "https://annuaire.example.test/me-dupont",
          });
        }
        // Registry reads: the recipient check before approval (two scopes), the origin lookup, the
        // admin-entry record (read + write), then the checks after approval and just before sending;
        // an opposition stops at the second one.
        // Listing address (thank you open): no admin entry (- 2); one read of the autopilot rule (+ 1), only when the
        // preview announced the thank-you.
        const stopped = opposition || scenario === "structure_opposition";
        expect(contactReads).toBe(
          stopped ? 7 : !thankYouOpen ? 9 : scenario === "thank_you_not_previewed" ? 7 : 8,
        );
        expect(mission.recipient_kind).toBe(thankYouOpen ? "source_lawyer" : "manual_professional");
      } finally {
        legal.privacyVersion = null;
        vi.unstubAllEnvs();
        vi.mocked(supabaseAdmin.from).mockReset();
        vi.mocked(supabaseAdmin.rpc).mockReset();
        emailMocks.sendResendEmail.mockReset();
      }
    },
  );

  describe("envoi à vérifier (n° 48)", () => {
    const attempt = (hoursAgo: number) => ({
      send_outcome: "unverified",
      last_send_attempt_at: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
    });

    it("autorise un renvoi dans les 24 h (même clé d'idempotence), le refuse au-delà", () => {
      expect(() =>
        assertUnverifiedSendWithinIdempotencyWindow({ metadata: attempt(2) }),
      ).not.toThrow();
      expect(() => assertUnverifiedSendWithinIdempotencyWindow({ metadata: attempt(25) })).toThrow(
        "fenêtre de 24 h",
      );
      expect(() =>
        assertUnverifiedSendWithinIdempotencyWindow({
          metadata: { send_outcome: "unverified" },
        }),
      ).toThrow("fenêtre de 24 h");
    });

    it("ne gêne pas une demande dont l'envoi n'est pas à vérifier", () => {
      expect(() => assertUnverifiedSendWithinIdempotencyWindow({ metadata: {} })).not.toThrow();
      expect(() =>
        assertUnverifiedSendWithinIdempotencyWindow({
          metadata: { last_send_attempt_at: "2020-01-01T00:00:00.000Z" },
        }),
      ).not.toThrow();
    });

    it("lève le drapeau une fois l'envoi confirmé", () => {
      expect(
        omitUnverifiedSendOutcome({ ...attempt(1), recipient_origin_url: "https://a.test" }),
      ).toEqual({
        last_send_attempt_at: expect.any(String),
        recipient_origin_url: "https://a.test",
      });
    });
  });

  it("detects the material gaps of an incomplete auction listing", () => {
    const gaps = detectInformationGaps(incompleteSale());

    // La date et la mise à prix sont publiées : elles ne sont pas redemandées.
    expect(gaps.map((gap) => gap.key)).toEqual([
      "documents",
      "photos",
      "visit",
      "occupancy",
      "surface",
      "cadastre",
    ]);
    // Deux questions au plus, dans l'ordre utile à l'acheteur ; jamais celles dont la réponse n'aboutit pas.
    const asked = (...except: string[]) =>
      selectDefaultInformationAgentQuestionKeys(gaps.filter((gap) => !except.includes(gap.key)));
    expect(asked()).toEqual(["surface", "occupancy"]);
    expect(asked("surface")).toEqual(["occupancy", "documents"]);
    expect(asked("surface", "occupancy")).toEqual(["documents", "visit"]);
    expect(asked("surface", "occupancy", "documents", "visit")).toEqual([]);
    expect(gaps.find((gap) => gap.key === "documents")).toMatchObject({
      priority: 100,
      blocking: true,
    });
    expect(gaps.find((gap) => gap.key === "documents")?.reason).toContain(
      "le cahier des conditions de vente, le procès-verbal descriptif, le dossier de diagnostics techniques",
    );
  });

  it("keeps vague source mentions and unusable attachments on the question list", () => {
    const gaps = detectInformationGaps({
      ...incompleteSale(),
      title: "Appartement à Bordeaux",
      source_description: "Composition et diagnostics à confirmer. Conditions de vente à vérifier.",
      documents_rich: [
        {
          url: "javascript:alert(1)",
          label: "Diagnostics",
          type: "diagnostics",
          extraction_status: null,
        },
      ],
      visit_dates: [{ note: "Visite à confirmer" }],
      sale_procedure: { verification: { status: "pending" } },
    });

    expect(gaps.map((gap) => gap.key)).toEqual(
      expect.arrayContaining(["documents", "visit", "composition"]),
    );
    expect(gaps.find((gap) => gap.key === "documents")?.reason).toContain("diagnostics");
  });

  it("asks about a contradictory date or price before the five subjects, two questions at most", () => {
    const price = { field: "starting_price_eur", selected: "85000", alternative: "95000" };
    const date = { field: "sale_date", selected: "2026-09-15", alternative: "2026-09-22" };
    const asked = (...source_conflicts: (typeof price)[]) =>
      selectDefaultInformationAgentQuestionKeys(
        detectInformationGaps({ ...incompleteSale(), source_conflicts }),
      );
    expect(asked()).toEqual(["surface", "occupancy"]);
    expect(asked(price)).toEqual(["starting_price_eur", "surface"]);
    expect(asked(date)).toEqual(["sale_date", "surface"]);
    expect(asked(price, date)).toEqual(["starting_price_eur", "sale_date"]);
  });

  it("asks for a missing price once surface, occupancy, pieces and visits are known", () => {
    const gaps = detectInformationGaps({
      ...incompleteSale(),
      starting_price_eur: null,
    });

    const known = ["surface", "occupancy", "documents", "visit"];
    expect(
      selectDefaultInformationAgentQuestionKeys(gaps.filter((gap) => !known.includes(gap.key))),
    ).toEqual(["starting_price_eur"]);
  });

  it("only asks for the pieces that are really missing", () => {
    const diagnostic = { url: "https://example.test/dpe.pdf", name: "DPE", type: "diagnostic" };
    const sale = { ...incompleteSale(), documents: [diagnostic] };
    const reason = detectInformationGaps(sale).find((gap) => gap.key === "documents")?.reason;
    expect(reason).toContain("cahier des conditions de vente");
    expect(reason).not.toContain("diagnostics");
    expect(
      detectInformationGaps({
        ...sale,
        documents: [
          diagnostic,
          { url: "https://example.test/ccv.pdf", name: "Cahier des conditions de vente" },
          { url: "https://example.test/pvd.pdf", name: "PVD.pdf" },
        ],
      }).some((gap) => gap.key === "documents" || gap.key === "sale_terms"),
    ).toBe(false);
  });

  it("asks about the diagnostics alone when the sale conditions are already there", () => {
    const gaps = detectInformationGaps({
      ...incompleteSale(),
      documents: [
        { url: "https://example.test/ccv.pdf", name: "Cahier des conditions de vente" },
        { url: "https://example.test/pvd.pdf", name: "PVD.pdf" },
      ],
    });
    expect(gaps.map((gap) => gap.key)).toContain("diagnostics");
    expect(gaps.map((gap) => gap.key)).not.toContain("documents");
  });

  it("does not ask again for a value already published by the source", () => {
    const sale = incompleteSale();
    const keys = detectInformationGaps(sale).map((gap) => gap.key);
    expect(keys).not.toContain("sale_date");
    expect(keys).not.toContain("starting_price_eur");

    const facts = getFactReliabilitiesFromClaims(sale, [
      {
        field_key: "sale_date",
        fact_status: "conflicted",
        value_jsonb: "2026-09-15T09:00:00.000Z",
        captured_at: "2026-09-10T12:00:00Z",
      },
    ]);
    expect(detectInformationGaps(sale, facts).map((gap) => gap.key)).toContain("sale_date");
  });

  it("does not invent default questions when no gap was identified", () => {
    expect(selectDefaultInformationAgentQuestionKeys([])).toEqual([]);
  });

  it("discovers contacts from collected source fields with provenance and avoids ambiguous auto-selection", () => {
    const candidates = discoverInformationAgentContacts({
      ...incompleteSale(),
      source_name: "info_encheres",
      source_url: "https://user:secret@example.test/vente/123?lot=1",
      lawyer_name: "Me Dupont",
      lawyer_contact: "Me Dupont <cabinet@example.test>",
      source_blocks: {
        notary_email: "etude@example.test",
        details: "Répondre à cabinet@example.test si besoin.",
      },
    });

    expect(candidates.map((candidate) => candidate.email)).toEqual([
      "cabinet@example.test",
      "etude@example.test",
    ]);
    // Organisateur de la vente inconnu et aucun bloc avocat : le nom du champ `lawyer_contact` ne fait pas
    // un avocat, c'est un contact de l'annonce.
    expect(candidates[0]).toMatchObject({
      name: "Me Dupont",
      role: "source_contact",
      recipientKind: "source_contact",
      confidence: "high",
    });
    expect(candidates[0]?.provenance[0]).toMatchObject({
      kind: "sale_field",
      field: "lawyer_contact",
      sourceName: "info_encheres",
      sourceUrl: "https://example.test/vente/123?lot=1",
    });
    expect(selectInformationAgentContact(candidates)).toBeNull();
  });

  it("auto-selects one high-confidence source contact and deduplicates repeated evidence", () => {
    const candidates = discoverInformationAgentContacts({
      ...incompleteSale(),
      source_name: "avoventes",
      source_url: "https://example.test/vente/123",
      lawyer_name: "Me Martin",
      lawyer_contact: "cabinet@example.test",
      source_description: "Contact : cabinet@example.test",
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.provenance).toHaveLength(2);
    expect(selectInformationAgentContact(candidates)?.email).toBe("cabinet@example.test");
  });

  it("builds a transparent, bounded draft without disclosing bidding capacity", () => {
    const draft = buildInformationRequestDraft({
      sale: incompleteSale(),
      recipientName: "Maître Dupont",
      questionKeys: ["documents", "photos", "visit"],
    });

    expect(draft.subject).toBe("Immojudis – question sur la vente Appartement T3 à Bordeaux");
    expect(draft.bodyText).toContain("vérifier avec vous quelques points de la fiche");
    expect(draft.bodyText).toContain("n’agit pas au nom d’un tribunal");
    expect(draft.bodyText).not.toContain("service indépendant");
    expect(draft.bodyText).toContain("Une réponse, même partielle, suffit");
    expect(draft.bodyText).toContain("Audience annoncée : 14 septembre 2026");
    expect(draft.bodyText).toContain("cahier des conditions de vente");
    expect(draft.bodyText).not.toContain("utilisateur intéressé");
    expect(draft.bodyText).not.toMatch(/plafond d.enchère|budget de l.utilisateur/i);
  });

  it("does not assert a contradictory date or price in a draft awaiting confirmation", () => {
    const sale = {
      ...incompleteSale(),
      source_conflicts: [
        { field: "sale_date", selected: "14 septembre", alternative: "15 septembre" },
        { field: "starting_price_eur", selected: "85000", alternative: "95000" },
      ],
    };
    const template = {
      ...DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE,
      blocks: DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE.blocks.map((block) =>
        block.id === "sale_details"
          ? { ...block, content: `${block.content}\n{{starting_price}}` }
          : block,
      ),
    };
    const draft = buildInformationRequestDraft({
      sale,
      questionKeys: ["sale_date", "starting_price_eur"],
      facts: getFactReliabilitiesFromClaims(sale, []),
      template,
    });

    expect(draft.bodyText).not.toContain("14 septembre 2026");
    expect(draft.bodyText).not.toContain("85 000 €");
    expect(draft.bodyText).toContain("Mise à prix à confirmer");
    expect(draft.bodyText).toContain("confirmer la date");
  });

  it("identifies the exact property and asks for the missing photos", () => {
    const draft = buildInformationRequestDraft({
      sale: { ...incompleteSale(), address: "12 rue du Palais, lot 7" },
      questionKeys: ["photos"],
    });

    expect(draft.bodyText).toContain("12 rue du Palais, lot 7");
    expect(draft.bodyText).toContain("Des photos du bien sont-elles consultables, et où ?");
    expect(draft.bodyText).not.toContain("transmettre des photos");
    expect(draft.bodyText).not.toContain("confirmer la surface");
  });

  it("omits an unknown hearing date and uses a neutral greeting", () => {
    const draft = buildInformationRequestDraft({
      sale: { ...incompleteSale(), sale_date: null },
      questionKeys: ["documents"],
    });

    expect(draft.subject).not.toContain("Date à confirmer");
    expect(draft.bodyText).toContain("Madame, Monsieur,");
    expect(draft.bodyText).not.toContain("Audience annoncée");
    expect(draft.bodyText).not.toContain("Date à confirmer");
  });

  it("greets the lawyer without the function printed after the name by the listing", () => {
    const draft = buildInformationRequestDraft({
      sale: incompleteSale(),
      recipientName: "Maître Jeanne Exemple, Avocat",
      questionKeys: ["documents"],
    });
    expect(draft.bodyText).toContain("Bonjour Maître Jeanne Exemple,\n");
    expect(withoutProfessionSuffix("Me Paul Martin - avocat au barreau de Lyon")).toBe(
      "Me Paul Martin",
    );
    expect(withoutProfessionSuffix("Maître Jean-Louis Avocat")).toBe("Maître Jean-Louis Avocat");
    expect(withoutProfessionSuffix("  ")).toBeNull();
  });

  it("signs with a person's name when one is configured, the team otherwise", () => {
    const signed = buildInformationRequestDraft({
      sale: incompleteSale(),
      questionKeys: ["documents"],
      signatureName: "  Antoine Martin,  fondateur ",
    });
    expect(signed.bodyText.endsWith("Antoine Martin, fondateur\nPour l’équipe Immojudis")).toBe(
      true,
    );
    const team = buildInformationRequestDraft({
      sale: incompleteSale(),
      questionKeys: ["documents"],
    });
    expect(team.bodyText.endsWith("Bien cordialement,\nL’équipe Immojudis")).toBe(true);
    // An edited closing is left alone.
    expect(withSignature("Merci.\nMaître X", "Antoine")).toBe("Merci.\nMaître X");
  });

  it("does not ask for the sale terms while the conditions of sale are requested", () => {
    const gaps = detectInformationGaps(incompleteSale());
    const keys = gaps.map((gap) => gap.key);
    expect(keys).toContain("documents");
    expect(keys).not.toContain("sale_terms");
  });

  it("keeps a long sale title short in the email subject", () => {
    const draft = buildInformationRequestDraft({
      sale: {
        ...incompleteSale(),
        title:
          "Appartement situé dans un immeuble ancien avec dépendances et plusieurs lots à Bordeaux",
      },
      questionKeys: ["documents"],
    });

    expect(draft.subject.length).toBeLessThanOrEqual(100);
    expect(draft.subject).toMatch(/^Immojudis – question sur la vente .+…$/);
    expect(draft.subject).not.toMatch(/audience|\d{2}\/\d{2}\/\d{4}/);
    expect(draft.bodyText).toContain("plusieurs lots à Bordeaux");
  });

  it("requires explicit admin approval for every send", () => {
    const base = {
      action: "approve_and_send",
      missionId: "22222222-2222-4222-8222-222222222222",
      recipientEmail: "cabinet@example.test",
      recipientName: "Maître Dupont",
      subject: "Demande de pièces",
      bodyText: "Bonjour, pourriez-vous transmettre les pièces du dossier ?",
    };

    expect(
      informationAgentAdminActionSchema.safeParse({
        ...base,
        approvalConfirmed: false,
      }).success,
    ).toBe(false);
    expect(informationAgentCreateSchema.safeParse({ saleId: base.missionId }).success).toBe(true);
  });

  it("accepts the admin send approval without a requester-email sharing flag", () => {
    const result = informationAgentAdminActionSchema.safeParse({
      action: "approve_and_send",
      missionId: "22222222-2222-4222-8222-222222222222",
      approvalConfirmed: true,
      previewFingerprint: "b".repeat(64),
      recipientEmail: "cabinet@example.test",
      recipientName: "Maître Dupont",
      subject: "Demande de pièces",
      bodyText: "Bonjour, pourriez-vous transmettre les pièces du dossier ?",
    });

    expect(result.success).toBe(true);
  });

  it("rejects the admin draft workflow for non-admin auth", async () => {
    await expect(
      createAdminInformationAgentDraft({
        auth: { isAdmin: false } as never,
        input: { saleId: "11111111-1111-4111-8111-111111111111" },
      }),
    ).rejects.toThrow(AdminRequiredError);
  });
});

describe("origine d'une mission rendue à la liste des envois", () => {
  it.each([
    [{ trigger: "autopilot" }, "autopilot"],
    [{ trigger: "manual" }, "manual"],
    [{}, null],
    [{ trigger: "inconnu" }, null],
  ] as const)("metadata %j : trigger %s", (metadata, trigger) => {
    const row = {
      id: "22222222-2222-4222-8222-222222222222",
      case_id: null,
      sale_id: null,
      status: "sent",
      recipient_kind: "source_lawyer",
      recipient_name: null,
      recipient_email: "cabinet@example.test",
      subject: "Objet",
      body_text: "Corps",
      question_keys: [],
      missing_information: [],
      failure_reason: null,
      approved_at: null,
      sent_at: null,
      replied_at: null,
      created_at: "2026-11-14T08:00:00Z",
      updated_at: "2026-11-14T08:00:00Z",
      metadata,
    };
    expect(missionFromRow(row as never).trigger).toBe(trigger);
  });
});

function incompleteSale(): AuctionSale {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Appartement T3 à Bordeaux",
    property_type: "apartment",
    postal_code: "33000",
    city: "Bordeaux",
    tribunal: "Tribunal judiciaire de Bordeaux",
    sale_date: "2026-09-14T09:00:00.000Z",
    starting_price_eur: 85_000,
    documents: null,
    documents_rich: null,
    media: null,
    visit_dates: null,
    occupancy_status: null,
    app_surface_m2: null,
    habitable_surface_m2: null,
    carrez_surface_m2: null,
    land_surface_m2: null,
    app_surface_kind: null,
    surface_scope: null,
    rooms_count: null,
    sale_procedure: null,
  } as AuctionSale;
}
