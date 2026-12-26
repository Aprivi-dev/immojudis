import {
  AUTO_PUBLICATION_MAX_ANALYZED_TEXT_CHARS,
  caseOpenForPublication,
  emailReplyRefusals,
  hasRefusedAttachment,
  isHandledAsRefusal,
  isIgnoredAutomaticReply,
  messageEvidenceState,
  type MessageEvidenceAnalysis,
} from "@/lib/information-agent/auto-publication-policy";
import { mentionsDoNotPublish } from "@/lib/information-agent/auto-publication-text";
import { nextWorkingDay } from "@/lib/information-agent/paris-time";
import type { ThankYouRefusal } from "@/lib/information-agent/thank-you-state";
import {
  THANK_YOU_FOOTER_VERSION,
  thankYouFooterVersionFor,
} from "@/lib/information-agent/thank-you-switch";
import { hasTextInsideOwnMessage } from "@/lib/information-agent-inbound/answer-marker";
import { detectPossiblePromptInjection } from "@/lib/information-agent-inbound/prompt-injection";
import {
  detectOptOutAnywhere,
  detectPossibleInformationAgentContactOptOut,
  detectRefusalToAnswer,
  mentionsWrongRecipient,
} from "@/lib/information-agent-inbound/reply-intent";
import { detectSaleStatusChange } from "@/lib/information-agent-inbound/sale-status-change";
import { unicodeWordBoundaries } from "@/lib/information-agent-inbound/unicode-boundaries";
import { parisDateKey, parisDateKeyOrNull } from "@/lib/paris-time";

/**
 * Remercier ou non l'avocat qui a répondu : règles pures, sans réseau ni base (`thank-you.ts` lit et envoie). Refus par
 * défaut : une donnée absente ou illisible, un doute sur le sens de la réponse, et rien ne part. Un refus à tort ne
 * coûte qu'un remerciement ; un envoi à tort écrit à quelqu'un qui a demandé le contraire.
 */

export type ThankYouMessageRow = {
  id: string;
  direction: string;
  message_kind: string;
  subject: string;
  body_text: string;
  received_at: string | null;
  sent_at: string | null;
  metadata: unknown;
};

export type ThankYouFacts = {
  informationCase: { status: string; metadata: unknown };
  /** `null` : l'adresse de la demande et celle du dossier diffèrent. */
  recipient: {
    recipientKind: string;
    role: string | null;
    saleAudience: unknown;
    email: string;
  } | null;
  /** Tous les messages du dossier, demande comprise. */
  messages: ThankYouMessageRow[];
  /** Statuts des informations extraites des réponses. */
  factStatuses: string[];
  /** Analyses des pièces et des corps de message du dossier. */
  analyses: Array<MessageEvidenceAnalysis & { messageId: string; isBody: boolean }>;
  sale: { available: boolean; saleDate: string | null; draftSaleDate: string | null };
};

function field(metadata: unknown, name: string): unknown {
  return metadata && typeof metadata === "object"
    ? (metadata as Record<string, unknown>)[name]
    : undefined;
}

/** La demande du dossier, si elle est unique et annonçait le remerciement (version du pied inscrite à l'envoi). */
export function announcedRequest<
  T extends Pick<ThankYouMessageRow, "direction" | "message_kind" | "metadata">,
>(messages: readonly T[]): T | null {
  const requests = messages.filter(
    (message) => message.direction === "outbound" && message.message_kind === "initial",
  );
  const [request] = requests;
  return requests.length === 1 &&
    field(request?.metadata, "thank_you_footer_version") === THANK_YOU_FOOTER_VERSION
    ? request!
    : null;
}

/** Réponses du dossier, de la plus ancienne à la plus récente, sans les réponses automatiques (absence, accusé). */
export function repliesOf(messages: readonly ThankYouMessageRow[]): ThankYouMessageRow[] {
  return messages
    .filter(
      (message) => message.direction !== "outbound" && !isIgnoredAutomaticReply(message.metadata),
    )
    .sort((left, right) => String(left.received_at).localeCompare(String(right.received_at)));
}

/**
 * Seul jour où le remerciement peut partir (AAAA-MM-JJ, Paris) : le jour ouvré qui suit la PREMIÈRE réponse. Une réponse
 * suivante, y compris au remerciement, ne le déplace pas. `null` : aucune réponse, ou date illisible.
 */
export function thankYouDay(messages: readonly ThankYouMessageRow[]): string | null {
  const replies = repliesOf(messages);
  if (!replies.length || replies.some((reply) => !reply.received_at)) return null;
  const day = parisDateKeyOrNull(replies[0]!.received_at);
  return day ? nextWorkingDay(day) : null;
}

/** `Message-ID` de la dernière réponse, recopié dans les en-têtes : forme stricte, sinon aucun envoi. */
export function threadMessageId(messages: readonly ThankYouMessageRow[]): string | null {
  const id = field(repliesOf(messages).at(-1)?.metadata, "rfc_message_id");
  return typeof id === "string" && /^<[!-;=?A-~]{1,300}@[!-;=?A-~]{1,200}>$/.test(id) ? id : null;
}

const URL_RE = /https?:\/\/\S+/giu;
/** Question sans point d'interrogation. */
const QUESTION_RE = unicodeWordBoundaries(
  /\b(?:(?:pouvez|pourriez|pourrez|avez|auriez|êtes|etes|seriez|savez|voulez|comptez)[-\s]vous|est[-\s]ce\s+que|qu['’]est[-\s]ce|(?:merci|veuillez|prie)\s+(?:de\s+|d['’])?(?:bien\s+vouloir\s+)?(?:me|nous|m['’])\s*(?:dire|pr[ée]ciser|confirmer|indiquer|rappeler|communiquer|transmettre|adresser|envoyer|faire|expliquer)|(?:souhait|voudr|aimer|d[ée]sir)\p{L}*\s+(?:savoir|conna[iî]tre|comprendre))\b/iu,
);
/** Droit exercé (accès, rectification, limitation, portabilité) ou correction demandée ; l'opposition a ses motifs. */
const RIGHT_RE = unicodeWordBoundaries(
  /\b(?:rectifi\p{L}*|corrig(?:ez|er)|modifi(?:ez|er)|droits?\s+d['’]acc[èe]s|droit\s+(?:à|a)\s+(?:la\s+)?(?:limitation|portabilit[ée])|limitation\s+du\s+traitement|portabilit[ée]|copie\s+de\s+(?:mes|nos)\s+donn[ée]es|(?:mes|nos)\s+donn[ée]es|(?:art\.?|article)\s*(?:1[2-9]|2[0-2])\b)/iu,
);

function refusalOfReply(reply: ThankYouMessageRow, request: ThankYouMessageRow) {
  // « Re: » suivi de notre objet : ses mots sont les nôtres. Tout autre objet est lu avec le corps.
  const subject = reply.subject.replace(/^(?:\s*(?:re|r[ée]p|tr|fwd?|aw)\s*:)+\s*/iu, "").trim();
  const text = [subject === request.subject.trim() ? null : reply.subject, reply.body_text]
    .filter(Boolean)
    .join("\n");
  if (text.length > AUTO_PUBLICATION_MAX_ANALYZED_TEXT_CHARS) return "data_missing";
  if (detectOptOutAnywhere(text) || detectPossibleInformationAgentContactOptOut(text)) {
    return "possible_opposition";
  }
  if (mentionsWrongRecipient(text)) return "wrong_recipient";
  if (mentionsDoNotPublish(text)) return "do_not_publish";
  if (detectSaleStatusChange(text)) return "sale_status_change";
  if (detectPossiblePromptInjection(text)) return "tool_instruction";
  if (detectRefusalToAnswer(text)) return "refusal_to_answer";
  if (RIGHT_RE.test(text)) return "right_exercised";
  const withoutLinks = text.replace(URL_RE, " ");
  if (withoutLinks.includes("?") || QUESTION_RE.test(withoutLinks)) return "question_asked";
  return hasTextInsideOwnMessage(reply.body_text) ? "reply_in_review" : null;
}

/** Premier motif de refus, ou `null` : le remerciement peut partir. */
export function refuseThankYou(
  facts: ThankYouFacts,
  now: Date,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ThankYouRefusal | null {
  const { informationCase, messages, sale } = facts;
  const request = announcedRequest(messages);
  if (!request) return "footer_not_announced";
  if (!facts.recipient) return "data_missing";
  if (!thankYouFooterVersionFor(facts.recipient, env)) return "recipient_not_lawyer";
  if (field(field(informationCase.metadata, "delivery"), "status") !== "delivered") {
    return "request_not_delivered";
  }
  if (!caseOpenForPublication(informationCase.status, informationCase.metadata)) {
    return "case_not_open";
  }
  if (messages.some((message) => message.direction === "outbound" && message !== request)) {
    return "already_answered";
  }

  const replies = repliesOf(messages);
  if (!replies.length) return "data_missing";
  for (const reply of replies) {
    if (isHandledAsRefusal(reply.metadata)) return "possible_opposition";
    const [refusal] = emailReplyRefusals(reply);
    if (refusal === "not_email_reply") return "not_email_reply";
    if (refusal === "reply_in_review") return "reply_in_review";
    if (refusal) return "sender_not_verified";
    const analyses = facts.analyses.filter((analysis) => analysis.messageId === reply.id);
    if (messageEvidenceState(analyses, now, hasRefusedAttachment(reply.metadata)) !== "complete") {
      return "evidence_not_read";
    }
    const wording = refusalOfReply(reply, request);
    if (wording) return wording;
  }
  // Toutes les analyses sont ici complètes : une pièce jointe lue suffit, à défaut une information gardée.
  if (
    !facts.factStatuses.some((status) => status !== "rejected") &&
    !facts.analyses.some((analysis) => !analysis.isBody)
  ) {
    return "nothing_useful";
  }

  if (!sale.available) return "sale_withdrawn";
  const saleDay = parisDateKeyOrNull(sale.saleDate);
  if (!saleDay || saleDay <= parisDateKey(now)) return "sale_past";
  if (sale.draftSaleDate !== null && parisDateKeyOrNull(sale.draftSaleDate) !== saleDay) {
    return "sale_past";
  }
  return threadMessageId(messages) ? null : "data_missing";
}
