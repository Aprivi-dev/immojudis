import "server-only";
import { createHash } from "node:crypto";
import type { InformationAgentEmailTemplateContent } from "@/lib/information-agent-email-template";
import type { AutopilotContactType } from "@/lib/information-agent/autopilot-rules";
import { COURT_REGISTRY_EMAIL_TEMPLATE } from "@/lib/information-agent/court-registry-template";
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
 * Empreinte du modèle propre à ce destinataire au type établi (`recipient-templates.ts`), ou nul s'il n'en a pas : il
 * reçoit alors le modèle publié. C'est aussi la révision que son brouillon enregistre
 * (`metadata.recipient_template_revision`).
 */
export function informationAgentAudienceTemplateFingerprint(
  audience: AutopilotContactType,
): string | null {
  const template =
    audience === "court_registry"
      ? COURT_REGISTRY_EMAIL_TEMPLATE
      : informationAgentAudienceTemplate(audience, true);
  return template ? informationAgentTemplateFingerprint(template) : null;
}
