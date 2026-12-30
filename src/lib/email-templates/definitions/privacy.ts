import { SAMPLE_APP_URL, SAMPLE_FROM, SAMPLE_RECIPIENT, variantFromMessage } from "../samples";
import type { EmailTemplateDefinition } from "../types";

/**
 * Suivi des demandes de droits (RGPD, rétractation) : l'exploitation est prévenue du dépôt, le demandeur
 * reçoit un accusé de réception puis un email de clôture. Figés : les textes d'effacement citent la
 * politique de confidentialité publiée.
 */

const facts = {
  requestType: "erasure",
  submittedAt: "2026-11-15T09:00:00Z",
  dueAt: "2026-12-15T09:00:00Z",
  subjectKind: "account",
} as const;

const withdrawalFacts = {
  ...facts,
  requestType: "contract_withdrawal",
  dueAt: "2026-11-29T09:00:00Z",
  declarant: "Camille Martin",
  message: null,
} as const;

const operator: EmailTemplateDefinition = {
  key: "privacy_request_operator",
  label: "Nouvelle demande de droits (exploitation)",
  description:
    "Envoyé au propriétaire au dépôt d’une demande : nature, dates, lien vers Conformité (ni l’adresse ni le message du demandeur).",
  category: "operations",
  sender: "ALERT_EMAIL_FROM",
  level: "readonly",
  async sample() {
    const { buildPrivacyRequestOperatorMessage } = await import("@/lib/privacy-request-emails");
    return [
      variantFromMessage(
        "operator",
        "Demande d’effacement déposée",
        buildPrivacyRequestOperatorMessage(facts, {
          from: SAMPLE_FROM,
          to: "proprietaire@exemple.fr",
          appUrl: SAMPLE_APP_URL,
        }),
      ),
    ];
  },
};

const acknowledgement: EmailTemplateDefinition = {
  key: "privacy_request_acknowledgement",
  label: "Accusé de réception d’une demande de droits",
  description:
    "Envoyé au demandeur au dépôt : nature, date, échéance et suivi ; pour une rétractation, le contrat concerné, le prénom et le nom déclarés, l’heure d’envoi et les précisions de la personne.",
  category: "privacy",
  sender: "TRANSACTIONAL_EMAIL_FROM",
  level: "readonly",
  async sample() {
    const { buildPrivacyRequestAcknowledgementMessage } =
      await import("@/lib/privacy-request-emails");
    const { DEFAULT_ANALYSIS_OFFER_LABEL, SALE_UNLOCK_PRICE_CENTS } =
      await import("@/lib/analysis-offer");
    const envelope = { from: SAMPLE_FROM, to: SAMPLE_RECIPIENT, appUrl: SAMPLE_APP_URL };
    return [
      variantFromMessage(
        "account",
        "Titulaire d’un compte",
        buildPrivacyRequestAcknowledgementMessage(facts, envelope),
      ),
      variantFromMessage(
        "withdrawal",
        "Rétractation de l’abonnement Analyse, avec précisions",
        buildPrivacyRequestAcknowledgementMessage(
          {
            ...withdrawalFacts,
            withdrawal: {
              kind: "subscription",
              subscribedAt: "2026-11-14T10:20:00Z",
              priceLabel: DEFAULT_ANALYSIS_OFFER_LABEL,
            },
            message: "Je me rétracte de l’abonnement souscrit le 14 novembre.\nMerci.",
          },
          envelope,
        ),
      ),
      variantFromMessage(
        "withdrawal-purchase",
        "Rétractation d’un achat à l’unité",
        buildPrivacyRequestAcknowledgementMessage(
          {
            ...withdrawalFacts,
            withdrawal: {
              kind: "sale_unlock_purchase" as const,
              purchase: { paidAt: "2026-11-10T08:00:00Z", amountCents: SALE_UNLOCK_PRICE_CENTS },
              saleLine: "Appartement, Marseille 8e · audience du 15 janvier 2027",
            },
          },
          envelope,
        ),
      ),
      variantFromMessage(
        "withdrawal-purchase-unknown",
        "Rétractation d’un achat à l’unité, date, prix et nom inconnus (demande ancienne)",
        buildPrivacyRequestAcknowledgementMessage(
          {
            ...withdrawalFacts,
            declarant: null,
            withdrawal: { kind: "sale_unlock_purchase" as const, purchase: null, saleLine: null },
          },
          envelope,
        ),
      ),
      variantFromMessage(
        "professional",
        "Professionnel sans compte",
        buildPrivacyRequestAcknowledgementMessage(
          { ...facts, subjectKind: "information_agent_professional" },
          envelope,
        ),
      ),
    ];
  },
};

const closure: EmailTemplateDefinition = {
  key: "privacy_request_closure",
  label: "Clôture d’une demande de droits",
  description:
    "Envoyé au demandeur quand la demande est traitée ou refusée ; pour un effacement, ce qui a été effacé et ce qui est conservé.",
  category: "privacy",
  sender: "TRANSACTIONAL_EMAIL_FROM",
  level: "readonly",
  async sample() {
    const { buildPrivacyRequestClosureMessage } = await import("@/lib/privacy-request-emails");
    const envelope = { from: SAMPLE_FROM, to: SAMPLE_RECIPIENT, appUrl: SAMPLE_APP_URL };
    const closedAt = "2026-11-20T09:00:00Z";
    return [
      variantFromMessage(
        "erasure",
        "Effacement du compte exécuté",
        buildPrivacyRequestClosureMessage(
          facts,
          { status: "completed", closedAt, erasureExecuted: true, response: null },
          envelope,
        ),
      ),
      variantFromMessage(
        "rejected",
        "Demande refusée, avec motifs",
        buildPrivacyRequestClosureMessage(
          { ...facts, requestType: "rectification" },
          {
            status: "rejected",
            closedAt,
            erasureExecuted: false,
            response: "L’information signalée figure telle quelle dans l’annonce publiée.",
          },
          envelope,
        ),
      ),
    ];
  },
};

export const PRIVACY_EMAIL_TEMPLATES: readonly EmailTemplateDefinition[] = [
  operator,
  acknowledgement,
  closure,
];
