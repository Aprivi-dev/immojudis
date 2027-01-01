import "server-only";
import type { Json } from "@/integrations/supabase/types";
import type { InformationAgentAddressOrigin } from "@/lib/information-agent-compliance";
import { autopilotEstablishedRecipientType } from "@/lib/information-agent/autopilot-rules";
import type { InformationAgentMissionRecipient } from "@/lib/information-agent/mission-identity";
import { informationAgentAudienceTemplateFingerprint } from "@/lib/information-agent/template-fingerprint";
import { isReplySenderType } from "@/lib/lawyer-fact-sources";
import type { ReplySenderType } from "@/lib/types";

/**
 * Type établi du destinataire d'un message qui annonce la reprise de sa réponse sans relecture, ou nul : greffe, adresse
 * saisie par l'équipe ou retrouvée par recherche, rôle non établi, ou brouillon écrit quand le texte promettait une
 * relecture. L'envoi l'enregistre (`metadata.established_recipient_type`), et la base ne publie sans relecture la
 * réponse d'un autre professionnel que l'avocat qu'avec cette marque (`information_agent_case_recipients`).
 */
export function announcedRecipientType({
  metadata,
  recipient,
  recipientKind,
  origin,
}: {
  metadata: Json;
  recipient: Pick<InformationAgentMissionRecipient, "questionAudience" | "roleAudience">;
  recipientKind: string;
  origin: Pick<InformationAgentAddressOrigin, "automated" | "courtRegistry">;
}): ReplySenderType | null {
  if (origin.automated || origin.courtRegistry) return null;
  const type = autopilotEstablishedRecipientType({ recipientKind, ...recipient });
  if (!isReplySenderType(type)) return null;
  if (type === "lawyer") return type;
  const revision =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? metadata.recipient_template_revision
      : null;
  return revision === informationAgentAudienceTemplateFingerprint(type) ? type : null;
}
