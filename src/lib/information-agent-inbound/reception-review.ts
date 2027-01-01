import "server-only";
import { mentionsDoNotPublish } from "@/lib/information-agent/auto-publication-text";
import { hasTextInsideOwnMessage } from "@/lib/information-agent-inbound/answer-marker";
import { detectPossiblePromptInjection } from "@/lib/information-agent-inbound/prompt-injection";
import {
  detectInformationAgentContactOptOut,
  detectOptOutAnywhere,
  detectPossibleInformationAgentContactOptOut,
  detectWrongRecipientSignal,
  hasSetAsideLegalNotice,
  mentionsWrongRecipient,
} from "@/lib/information-agent-inbound/reply-intent";
import { detectSaleStatusChange } from "@/lib/information-agent-inbound/sale-status-change";
import {
  inboundReviewReason,
  type InboundSender,
  type InboundSenderAuthentication,
} from "@/lib/information-agent-inbound/sender-authentication";

export type ReadingReviewReason =
  | "sender_other_domain"
  | "sale_status_change"
  | "text_in_own_message"
  | "publication_wording";

/**
 * Motif de relecture d'une réponse, l'expéditeur d'abord, puis le contenu. Deux effets différents :
 *   * `unreadReason` : la réponse n'est pas lue, ni par les règles ni par l'IA et ses pièces ne sont pas
 *     conservées (expéditeur non authentifié, plainte ou opposition possible, mauvais destinataire, consigne adressée à
 *     un modèle) ;
 *   * `readingReason` : la réponse est lue et ses pièces gardées pour la relecture, mais rien n'en est publié sans
 *     elle (expéditeur d'un autre domaine que le contact, vente reportée ou annulée, texte ajouté ou modifié dans
 *     notre message, demande de ne pas publier ou mention type mise de côté).
 *
 * `receivedText` est tout le message reçu, hors nos propres phrases (`cleanInboundReply`) : un signal écrit dans la
 * version HTML, sous la signature ou dans l'historique compte, au moins pour la relecture.
 */
export function reviewReceivedReply({
  subject,
  bodyText,
  receivedText,
  sender,
  outsiderUnread,
  senderAuthentication,
}: {
  subject: string | null | undefined;
  bodyText: string;
  receivedText: string;
  sender: InboundSender;
  /** Un tiers n'est pas lu : les pièces du dossier sont à leur plafond. */
  outsiderUnread: boolean;
  senderAuthentication: InboundSenderAuthentication;
}): { unreadReason: string | null; readingReason: ReadingReviewReason | null } {
  // Sans version HTML ni coupe, le corps gardé est tout le message reçu : il n'est lu qu'une fois.
  const texts = [...new Set([bodyText, receivedText])];
  const everything = [subject, ...texts].filter(Boolean).join("\n");
  return {
    unreadReason:
      inboundReviewReason({ sender, outsiderUnread, senderAuthentication }) ??
      (detectInformationAgentContactOptOut(bodyText) ||
      texts.some(detectPossibleInformationAgentContactOptOut) ||
      detectOptOutAnywhere(everything)
        ? "possible_opposition"
        : null) ??
      wrongRecipientReviewReason(
        bodyText,
        receivedText,
        sender === "recipient" && senderAuthentication.status === "pass",
      ) ??
      (detectPossiblePromptInjection(everything) ? "possible_prompt_injection" : null),
    readingReason:
      readingReviewReason(bodyText, everything) ??
      (sender === "other" ? "sender_other_domain" : null),
  };
}

function readingReviewReason(bodyText: string, everything: string): ReadingReviewReason | null {
  if (detectSaleStatusChange(everything)) return "sale_status_change";
  if (hasTextInsideOwnMessage(bodyText)) return "text_in_own_message";
  return hasSetAsideLegalNotice(bodyText) || mentionsDoNotPublish(everything)
    ? "publication_wording"
    : null;
}

/**
 * Motif de relecture « mauvais destinataire ». Une formule sans ambiguïté du contact sollicité, authentifié, donne
 * `wrong_recipient` (exclusion de l'identité du pilote, arrêt du pilote si le message venait de lui) ; tout le
 * reste (vocabulaire voisin, autre expéditeur) est envoyé en relecture humaine, sans arrêt.
 */
function wrongRecipientReviewReason(
  bodyText: string,
  receivedText: string,
  fromContact: boolean,
): "wrong_recipient" | "possible_wrong_recipient" | null {
  const signal = detectWrongRecipientSignal(bodyText);
  if (!signal && !mentionsWrongRecipient(receivedText)) return null;
  return signal === "strong" && fromContact ? "wrong_recipient" : "possible_wrong_recipient";
}
