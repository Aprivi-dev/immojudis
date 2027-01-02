import "server-only";
import { mentionsDoNotPublish } from "@/lib/information-agent/auto-publication-text";
import {
  detectOptOutAnywhere,
  detectPossibleInformationAgentContactOptOut,
  mentionsWrongRecipient,
} from "@/lib/information-agent-inbound/reply-intent";

/** Objet et corps d'une réponse. « Re: » suivi de notre objet : ses mots sont les nôtres, ils ne comptent pas. */
export function replyOwnText(
  reply: { subject: string; body_text: string },
  requestSubject: string,
): string {
  const subject = reply.subject.replace(/^(?:\s*(?:re|r[ée]p|tr|fwd?|aw)\s*:)+\s*/iu, "").trim();
  return [subject === requestSubject.trim() ? null : reply.subject, reply.body_text]
    .filter(Boolean)
    .join("\n");
}

/**
 * Demande que porte la réponse au lieu d'une information : opposition ou exercice d'un droit, erreur de destinataire,
 * demande de ne pas publier. Dans le doute, elle en porte une. Nul : aucune.
 */
export function replyObjection(
  text: string,
): "possible_opposition" | "wrong_recipient" | "do_not_publish" | null {
  if (detectOptOutAnywhere(text) || detectPossibleInformationAgentContactOptOut(text)) {
    return "possible_opposition";
  }
  if (mentionsWrongRecipient(text)) return "wrong_recipient";
  return mentionsDoNotPublish(text) ? "do_not_publish" : null;
}
