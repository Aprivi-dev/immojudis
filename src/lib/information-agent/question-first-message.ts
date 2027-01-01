import type { InformationAgentEmailTemplateContent } from "@/lib/information-agent-email-template";
import type { InformationAgentQuestionKey } from "@/lib/information-agent-questions";

/**
 * Message « question en tête » de l'agent d'information, et formulaire à choix fermés qui l'accompagne. Module pur.
 *
 * Fermé par défaut : seule la valeur exacte `true` de `INFORMATION_AGENT_QUESTION_FIRST_ENABLED` l'ouvre, après
 * accord du propriétaire sur le texte. Ouvert, il remplace le modèle publié, celui de l'avocat ; les autres
 * destinataires ont toujours le leur (`recipient-templates.ts`), et le greffe le sien. Chaque brouillon garde sa forme
 * (`message_layout`) : ouvrir ou fermer le réglage ne change pas un message déjà préparé ou envoyé.
 */
export function questionFirstMessageOpen(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env.INFORMATION_AGENT_QUESTION_FIRST_ENABLED === "true";
}

/**
 * Révision propre, hors de la suite des modèles publiés en base : un brouillon préparé sous l'autre forme est
 * régénéré. À augmenter à chaque changement du texte ci-dessous.
 */
export const QUESTION_FIRST_TEMPLATE_REVISION = 1_000_001;

const QUESTION_FIRST_LAYOUT = "question_first";

/** Marque inscrite dans `metadata` d'une mission dont le message a la question en tête. */
export const QUESTION_FIRST_METADATA = { message_layout: QUESTION_FIRST_LAYOUT } as const;

/** `asksDocuments` : la demande porte sur les pièces, donc rien n'y dit qu'il est inutile d'en joindre. */
export type QuestionFirstLayout = { asksDocuments: boolean };

/** Lit cette marque sur une mission : mise en page de l'email et formulaire. `null` : autre message. */
export function questionFirstLayout(mission: {
  metadata?: unknown;
  question_keys: readonly string[];
}): QuestionFirstLayout | null {
  const { metadata } = mission;
  const marked =
    typeof metadata === "object" &&
    metadata !== null &&
    (metadata as Record<string, unknown>).message_layout === QUESTION_FIRST_LAYOUT;
  return marked ? { asksDocuments: asksForDocuments(mission.question_keys) } : null;
}

export function asksForDocuments(questionKeys: readonly string[]): boolean {
  return questionKeys.includes("documents");
}

/** Questions dont le texte est propre à ce message ; les autres gardent celui de `INFORMATION_AGENT_QUESTIONS`. */
export const QUESTION_FIRST_QUESTION_TEXT: Partial<Record<InformationAgentQuestionKey, string>> = {
  documents:
    "Où le cahier des conditions de vente et ses annexes peuvent-ils être consultés ? Un lien suffit. S’ils sont librement remis aux candidats acquéreurs, vous pouvez aussi les joindre à votre réponse.",
};

const OPTIONAL_REPLY_NOTICE =
  "Répondre est facultatif. Ne communiquez que des informations déjà destinées à tout candidat acquéreur : votre secret professionnel prime sur notre demande.";

/** Sous les questions du formulaire, comme dans l'email (relecture juridique : un lien ne suffit pas). */
export function optionalReplyNotice(asksDocuments: boolean): string {
  return asksDocuments
    ? OPTIONAL_REPLY_NOTICE
    : `${OPTIONAL_REPLY_NOTICE} Inutile de joindre des pièces.`;
}

function replyInstructions(asksDocuments: boolean): string {
  return `Un retour à cet email suffit aussi, même en un mot sous la question.\n\n${optionalReplyNotice(asksDocuments)}`;
}

/**
 * Ordre fixé par la relecture juridique : qui écrit et quelle vente ; les questions et le lien (ajouté par le
 * rendu) ; juste dessous facultatif, secret professionnel, publication, IA, origine de l'adresse (ajoutée par le
 * rendu), puis l'opposition à part et le pied entier.
 */
export const QUESTION_FIRST_EMAIL_TEMPLATE: InformationAgentEmailTemplateContent = {
  name: "Demande de précisions, question en tête — version 1",
  subjectTemplate: "Immojudis – {{question_topics}}, vente immobilière, {{location}}",
  blocks: [
    { id: "greeting", kind: "dynamic", label: "Formule d’appel", content: "{{salutation}}" },
    {
      id: "identity",
      kind: "fixed",
      label: "Objet du message",
      content: "Immojudis, site privé d’information ; nous n’agissons pas au nom d’un tribunal.",
    },
    {
      id: "sale_details",
      kind: "dynamic",
      label: "Informations de la vente",
      content: "Vente concernée : {{sale_reference}}\n{{hearing_line}}\n{{price_line}}",
    },
    {
      id: "questions",
      kind: "dynamic",
      label: "Questions adaptées à l’annonce",
      content: "{{questions}}",
    },
    {
      id: "reply_instructions",
      kind: "fixed",
      label: "Consignes de réponse",
      content: replyInstructions(false),
    },
    {
      id: "request_intro",
      kind: "fixed",
      label: "Introduction de la demande",
      content:
        "Certaines informations d’une réponse par email peuvent être reprises automatiquement sur la fiche, après une analyse par un outil d’IA et sans relecture préalable par notre équipe ; vous pouvez en demander le retrait à tout moment. Une réponse par le formulaire est toujours relue par notre équipe avant publication.",
    },
    {
      id: "closing",
      kind: "fixed",
      label: "Conclusion et signature",
      // Un seul paragraphe : le rendu place l'origine de l'adresse juste avant le dernier.
      content: "Merci par avance.\nL’équipe Immojudis",
    },
  ],
};

/** Le modèle ci-dessus, dont l'empreinte est approuvée, sans « Inutile de joindre des pièces » si elles sont demandées. */
export function questionFirstTemplate(
  questionKeys: readonly InformationAgentQuestionKey[],
): InformationAgentEmailTemplateContent {
  const content = replyInstructions(asksForDocuments(questionKeys));
  return {
    ...QUESTION_FIRST_EMAIL_TEMPLATE,
    blocks: QUESTION_FIRST_EMAIL_TEMPLATE.blocks.map((block) =>
      block.id === "reply_instructions" ? { ...block, content } : block,
    ),
  };
}
