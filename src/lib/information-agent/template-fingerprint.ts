import "server-only";
import { createHash } from "node:crypto";
import type { InformationAgentEmailTemplateContent } from "@/lib/information-agent-email-template";
import type { InformationAgentQuestionAudience } from "@/lib/information-agent/recipient-questions";
import { informationAgentAudienceTemplate } from "@/lib/information-agent/recipient-templates";

/**
 * Empreinte d'un modèle de message (objet et blocs, sans le nom) : elle change avec le texte. Elle porte sur le
 * contenu et non sur un numéro de révision, pour couvrir aussi les modèles écrits dans le code.
 */
export function informationAgentTemplateFingerprint(
  content: InformationAgentEmailTemplateContent,
): string {
  return createHash("sha256")
    .update(JSON.stringify({ subjectTemplate: content.subjectTemplate, blocks: content.blocks }))
    .digest("hex")
    .slice(0, 16);
}

/**
 * Empreinte du modèle propre à ce destinataire (`recipient-templates.ts`), ou nul s'il n'en a pas : il reçoit alors
 * le modèle publié. C'est aussi la révision que son brouillon enregistre (`metadata.recipient_template_revision`).
 */
export function informationAgentAudienceTemplateFingerprint(
  audience: InformationAgentQuestionAudience,
): string | null {
  const template = informationAgentAudienceTemplate(audience);
  return template ? informationAgentTemplateFingerprint(template) : null;
}
