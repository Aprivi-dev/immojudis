import {
  SAMPLE_APP_URL,
  SAMPLE_FROM,
  SAMPLE_RECIPIENT,
  SAMPLE_SALE_A,
  variantFromMessage,
} from "../samples";
import type { EmailTemplateDefinition } from "../types";

/**
 * Emails échangés avec des tiers ou avec l'équipe : mise en relation avec un avocat, incident
 * d'exploitation, message du formulaire de contact. Figés (données de tiers, garde-fous).
 */

const lawyerReferral: EmailTemplateDefinition = {
  key: "lawyer_referral",
  label: "Mise en relation avec un avocat",
  description: "Envoyé à l’avocat référencé quand un compte demande à être mis en relation.",
  category: "lawyer",
  sender: "TRANSACTIONAL_EMAIL_FROM",
  level: "readonly",
  async sample() {
    const { buildLawyerReferralEmailMessage } = await import("@/lib/admin-lawyer-referrals");
    const message = buildLawyerReferralEmailMessage({
      from: SAMPLE_FROM,
      appUrl: SAMPLE_APP_URL,
      recipientEmail: "cabinet@exemple-avocat.fr",
      lawyer: { display_name: "Maître Dupont" },
      request: {
        id: "r1",
        requester_email: SAMPLE_RECIPIENT,
        phone: "06 12 34 56 78",
        preferred_contact_method: "either",
        message: "Bonjour, je souhaite être accompagnée pour l’audience.",
        financing_ready: true,
        max_bid_eur: 150000,
        sale_snapshot: {
          id: SAMPLE_SALE_A,
          title: "Maison à Bordeaux",
          city: "Bordeaux",
          department: "33",
        },
      } as never,
    });
    return [variantFromMessage("referral", "Demande complète", message)];
  },
};

const lawyerReferralOperator: EmailTemplateDefinition = {
  key: "lawyer_referral_operator",
  label: "Nouvelle demande de mise en relation (exploitation)",
  description:
    "Envoyé au propriétaire quand une demande arrive : la vente, si un avocat est proposé, lien vers Avocats (ni les coordonnées de l’acheteur ni le nom de l’avocat).",
  category: "operations",
  sender: "ALERT_EMAIL_FROM",
  level: "readonly",
  async sample() {
    const { buildLawyerReferralOperatorMessage } =
      await import("@/lib/lawyer-referral-operator-notice");
    const facts = {
      saleTitle: "Maison à Bordeaux",
      tribunal: "Tribunal judiciaire de Bordeaux",
      saleDate: "2027-01-14",
    };
    const envelope = { from: SAMPLE_FROM, to: "proprietaire@exemple.fr", appUrl: SAMPLE_APP_URL };
    return [
      variantFromMessage(
        "proposed",
        "Un avocat est proposé",
        buildLawyerReferralOperatorMessage({ ...facts, lawyerProposed: true }, envelope),
      ),
      variantFromMessage(
        "manual",
        "À traiter à la main",
        buildLawyerReferralOperatorMessage({ ...facts, lawyerProposed: false }, envelope),
      ),
    ];
  },
};

const operationsIncident: EmailTemplateDefinition = {
  key: "operations_incident",
  label: "Alerte critique d’exploitation",
  description:
    "Envoyée tout de suite au propriétaire quand une alerte critique s’ouvre, s’aggrave ou qu’un avertissement devient critique.",
  category: "operations",
  sender: "ALERT_EMAIL_FROM",
  level: "readonly",
  async sample() {
    const { buildOperationalAlertEmail } = await import("@/lib/operational-alerts");
    const message = buildOperationalAlertEmail(
      {
        alert_key: "pipeline.inventory.stale",
        category: "import",
        severity: "critical",
        event_type: "opened",
        details: { enabled_sources: 3, sources_with_recent_inventory: 0 },
        first_seen_at: "2026-11-01T06:00:00Z",
        last_seen_at: "2026-11-01T07:00:00Z",
        resolved_at: null,
        notification_version: 1,
      },
      "production",
      { from: SAMPLE_FROM, to: "proprietaire@exemple.fr" },
    );
    return [variantFromMessage("incident", "Alerte critique ouverte", message)];
  },
};

const operationsDigest: EmailTemplateDefinition = {
  key: "operations_digest",
  label: "Résumé du matin des alertes d’exploitation",
  description:
    "Envoyé au propriétaire une fois par jour : alertes ouvertes, refermées et toujours ouvertes. Rien à dire, pas d’email.",
  category: "operations",
  sender: "ALERT_EMAIL_FROM",
  level: "readonly",
  async sample() {
    const { buildOperationalAlertDigestMessage } = await import("@/lib/operational-alert-digest");
    const alert = {
      label: "Demandes d’actualisation des fiches en attente",
      place: "Opérations",
      severity: "warning",
      openedAt: "2026-11-01T13:30:00Z",
      resolvedAt: null,
    };
    const message = buildOperationalAlertDigestMessage(
      {
        since: "2026-11-01T06:00:00Z",
        opened: [alert],
        closed: [
          {
            ...alert,
            label: "Tâches planifiées en retard",
            severity: "critical",
            openedAt: "2026-11-01T08:00:00Z",
            resolvedAt: "2026-11-01T16:00:00Z",
          },
        ],
        stillOpen: [
          {
            ...alert,
            label: "Données de ventes de référence (DVF) à actualiser",
            place: "Configuration",
            openedAt: "2026-10-30T08:00:00Z",
          },
        ],
      },
      { from: SAMPLE_FROM, to: "proprietaire@exemple.fr", appUrl: SAMPLE_APP_URL },
    );
    return [variantFromMessage("digest", "Ouverte, refermée et toujours ouverte", message)];
  },
};

const repliesReviewDigest: EmailTemplateDefinition = {
  key: "replies_review_digest",
  label: "Résumé quotidien des réponses à relire",
  description:
    "Envoyé au propriétaire : réponses de l’agent à relire et messages non rattachés (sans le corps).",
  category: "operations",
  sender: "ALERT_EMAIL_FROM",
  level: "readonly",
  async sample() {
    const { buildRepliesReviewDigestMessage } = await import("@/lib/replies-review-digest");
    const message = buildRepliesReviewDigestMessage(
      {
        replies: {
          total: 12,
          entries: [
            {
              sender: "Cabinet Exemple <cabinet@exemple-avocat.fr>",
              subject: "Re : Vente du 10 décembre",
            },
            {
              sender: "Greffe civil <greffe@exemple.justice.test>",
              subject: "Re : Demande de pièces",
            },
          ],
        },
        unrouted: {
          total: 1,
          entries: [{ sender: "inconnu@exemple.test", subject: "Question sans référence" }],
        },
      },
      {
        from: SAMPLE_FROM,
        to: "proprietaire@exemple.fr",
        panelUrl: `${SAMPLE_APP_URL}/admin/agent-ia`,
      },
    );
    return [variantFromMessage("digest", "Réponses et messages non rattachés", message)];
  },
};

const contactMessage: EmailTemplateDefinition = {
  key: "contact_message",
  label: "Message du formulaire de contact",
  description: "Reçu par l’équipe quand un visiteur écrit depuis la page Contact (texte seul).",
  category: null,
  sender: "CONTACT_EMAIL_FROM",
  level: "readonly",
  async sample() {
    const { buildContactEmail } = await import("@/lib/contact-message");
    const email = buildContactEmail(
      {
        name: "Marie Durand",
        email: SAMPLE_RECIPIENT,
        subject: "annonce",
        message: "Bonjour, j’ai une question sur l’offre.",
      },
      { to: "contact@immojudis.com", from: SAMPLE_FROM },
    );
    return [
      {
        key: "contact",
        label: "Question sur une annonce",
        subject: email.subject,
        html: null,
        text: email.text,
      },
    ];
  },
};

export const OPERATIONS_EMAIL_TEMPLATES: readonly EmailTemplateDefinition[] = [
  lawyerReferral,
  lawyerReferralOperator,
  operationsIncident,
  operationsDigest,
  repliesReviewDigest,
  contactMessage,
];
