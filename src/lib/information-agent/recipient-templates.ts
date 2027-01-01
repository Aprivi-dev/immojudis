/**
 * Texte du message selon le destinataire. MODULE PUR. L'avocat poursuivant garde le modèle publié
 * (`DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE` ou sa version en base, ou le message « question en tête ») et le greffe
 * le sien (`court-registry-template.ts`). Chaque autre destinataire a le sien, écrit ici.
 *
 * Mêmes blocs, même ordre et même rendu que le message « question en tête » (`question-first-message.ts`), donc même
 * pied RGPD et mêmes contrôles (aucune mention commerciale, au moins une question).
 *
 * La réponse d'un autre destinataire que l'avocat poursuivant n'est jamais publiée automatiquement (motif
 * `recipient_not_lawyer` de `auto-publication-policy.ts`) : ces textes annoncent la relecture de l'équipe et changent
 * avec cette règle. Aucun n'invite à joindre de pièces, et le lien de dépôt n'est pas ajouté.
 */
import type {
  InformationAgentEmailBlock,
  InformationAgentEmailTemplateContent,
} from "@/lib/information-agent-email-template";
import {
  questionFirstLayout,
  QUESTION_FIRST_EMAIL_TEMPLATE,
  type QuestionFirstLayout,
} from "@/lib/information-agent/question-first-message";
import type { InformationAgentQuestionAudience } from "@/lib/information-agent/recipient-questions";

const REPLY_BY_EMAIL = "Un retour à cet email suffit, même en un mot sous la question.";
const NO_ATTACHMENTS = "Inutile de joindre des pièces.";
const REVIEWED_REPLY =
  "Votre réponse est lue avec l’aide d’un outil d’IA, puis relue par notre équipe avant toute mise à jour de la fiche.";

function audienceTemplate({
  name,
  subject,
  identity,
  sale = "Vente concernée",
  reply = REPLY_BY_EMAIL,
  limits,
}: {
  name: string;
  /** Ce qui suit la marque dans l'objet, avant la ville. */
  subject: string;
  identity: string;
  sale?: string;
  reply?: string;
  /** Ce que le destinataire peut communiquer, et ce qui prime sur notre demande. */
  limits: string;
}): InformationAgentEmailTemplateContent {
  const contents: Partial<Record<InformationAgentEmailBlock["id"], string>> = {
    identity,
    sale_details: `${sale} : {{sale_reference}}\n{{hearing_line}}`,
    reply_instructions: `${reply}\n\nRépondre est facultatif. ${limits} ${NO_ATTACHMENTS}`,
    request_intro: REVIEWED_REPLY,
  };
  return {
    name,
    subjectTemplate: `Immojudis – ${subject}, {{location}}`,
    blocks: QUESTION_FIRST_EMAIL_TEMPLATE.blocks.map((block) => ({
      ...block,
      content: contents[block.id] ?? block.content,
    })),
  };
}

const IDENTITY = "Immojudis, site privé d’information sur les ventes immobilières ;";
const PUBLIC_INFORMATION =
  "Ne communiquez que des informations déjà destinées à tout candidat acquéreur";

/** Modèle propre à chaque destinataire ; `null` : le modèle publié des professionnels s'applique. */
const AUDIENCE_TEMPLATES: Record<
  InformationAgentQuestionAudience,
  InformationAgentEmailTemplateContent | null
> = {
  lawyer: null,
  notary: audienceTemplate({
    name: "Demande à un notaire — version 2",
    subject: "{{question_topics}}, vente immobilière",
    identity: `${IDENTITY} nous n’agissons au nom d’aucun office ni d’aucun tribunal.`,
    limits: `${PUBLIC_INFORMATION} : votre secret professionnel prime sur notre demande.`,
  }),
  state_service: audienceTemplate({
    name: "Demande à un service de l’État — version 2",
    subject: "{{question_topics}}, cession immobilière",
    identity: `${IDENTITY} nous n’agissons au nom d’aucune administration.`,
    sale: "Cession concernée",
    reply: `${REPLY_BY_EMAIL} Vous pouvez transmettre ce message au service chargé de la cession.`,
    limits:
      "Ne communiquez que des informations déjà destinées à tout candidat : les règles de votre administration priment sur notre demande.",
  }),
  judicial_officer: audienceTemplate({
    name: "Demande à un commissaire de justice — version 1",
    subject: "{{question_topics}}, vente immobilière",
    identity: `${IDENTITY} nous n’agissons pas au nom d’un tribunal.`,
    limits: `${PUBLIC_INFORMATION}, et rien sur les personnes concernées par la procédure : votre secret professionnel prime sur notre demande.`,
  }),
  // Ni l'objet ni le corps ne disent d'où vient le bien (vente de l'AGRASC).
  sale_organizer: audienceTemplate({
    name: "Demande à l’organisateur d’une vente — version 1",
    subject: "{{question_topics}}, vente immobilière",
    identity: `${IDENTITY} nous n’agissons au nom d’aucune administration ni d’aucun tribunal.`,
    limits: `${PUBLIC_INFORMATION}, et rien sur l’origine du bien ni sur une personne.`,
  }),
  // Rien ne dit que l'adresse vient de l'annonce (elle peut être saisie) : la phrase d'origine du rendu le précise.
  other: audienceTemplate({
    name: "Demande à un contact au rôle non établi — version 1",
    subject: "question sur une vente immobilière",
    identity: `${IDENTITY} nous n’agissons pas au nom d’un tribunal.`,
    reply: `${REPLY_BY_EMAIL} Si cette vente ne vous concerne pas, répondez « mauvais destinataire ».`,
    limits: `${PUBLIC_INFORMATION}.`,
  }),
};

export function informationAgentAudienceTemplate(
  audience: InformationAgentQuestionAudience,
): InformationAgentEmailTemplateContent | null {
  return AUDIENCE_TEMPLATES[audience];
}

/**
 * Message à l'avocat poursuivant ou à un greffe : lien de dépôt, et mise en page retenue par le brouillon. Les autres
 * destinataires ont la question en tête, sans lien de dépôt.
 */
type InformationAgentMessageTarget = { audience: unknown; courtRegistry: boolean };

/** Le message propose-t-il le lien de dépôt ? */
export function informationAgentMessageInvitesDocuments({
  audience,
  courtRegistry,
}: InformationAgentMessageTarget): boolean {
  return courtRegistry || audience === "lawyer";
}

export function informationAgentMessageLayout(
  target: InformationAgentMessageTarget,
  mission: Parameters<typeof questionFirstLayout>[0],
): QuestionFirstLayout | null {
  return informationAgentMessageInvitesDocuments(target)
    ? questionFirstLayout(mission)
    : { asksDocuments: false };
}
