import "server-only";
import { markInformationAgentCaseDelivery } from "@/lib/information-agent-inbound/case-delivery";
import { Resend, type EmailReceivedEvent } from "resend";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database, Json } from "@/integrations/supabase/types";
import { z } from "zod";
import {
  INBOUND_ATTACHMENT_LINK_TTL_MS,
  type InformationAgentInboundResult,
  optionalText,
} from "@/lib/information-agent-inbound/types";
import {
  boundedInboundError,
  cleanInboundBody,
  cleanInboundReply,
  mergeJsonObject,
  normalizeEmail,
  replyTextForExtraction,
} from "@/lib/information-agent-inbound/text";
import {
  ensureInboundJobLease,
  type InboundJobLeaseGuard,
  InformationAgentInboundLeaseLostError,
} from "@/lib/information-agent-inbound/lease";
import {
  inboundSenderMetadata,
  inboundSenderOf,
  normalizeInboundSenderAuthentication,
} from "@/lib/information-agent-inbound/sender-authentication";
import {
  classifyInformationAgentReplyIntent,
  collectInboundTokens,
  detectInformationAgentContactOptOut,
  detectOptOutWithoutOwnMessage,
  findInboundToken,
} from "@/lib/information-agent-inbound/reply-intent";
import {
  addInboundLeaseFence,
  inboundProcessingState,
  updateInboundMessageMetadata,
  updateInboundProcessingState,
} from "@/lib/information-agent-inbound/processing-state";
import { reviewReceivedReply } from "@/lib/information-agent-inbound/reception-review";
import { extractInformationAgentFacts } from "@/lib/information-agent-inbound/fact-extraction";
import {
  fetchInboundAttachments,
  OUTSIDER_EVIDENCE_CAP,
  outsiderEvidenceRoom,
  persistFactCandidates,
  persistInboundBodyEvidence,
  storeInboundAttachments,
} from "@/lib/information-agent-inbound/attachments";
import {
  enqueueInformationAgentInboundJob,
  failInformationAgentInboundJob,
  markInboundMessageIgnored,
  renewInformationAgentInboundJobLease,
  replayEventForInboundJob,
  settleInformationAgentInboundJob,
} from "@/lib/information-agent-inbound/job-queue";
import {
  InboundEmailReadError,
  parseReceivedEmailExtras,
  readInboundEmail,
  readUnroutedInboundEmail,
  type ReceivedInboundEmail,
  replayedInboundEvent,
} from "@/lib/information-agent-inbound/received-email";
import {
  ignoreUnrecognizedRoundtripProbe,
  isUnrecognizedRoundtripProbe,
  settleRoundtripProbe,
} from "@/lib/information-agent-inbound/roundtrip-probe-receipt";
import {
  chooseTokenlessReplyCase,
  citedCaseClues,
  loadTokenlessReplyCases,
} from "@/lib/information-agent-inbound/tokenless-reply";
import { recordReplyPause } from "@/lib/information-agent/reply-pause";
import { TOKENLESS_REPLY_CHANNEL } from "@/lib/information-agent/reply-channel";
import { buildThankYouMessage } from "@/lib/information-agent/thank-you-message";
import { informationAgentPortalSecret } from "@/lib/information-agent-signed-link";
import { findRoundtripProbe } from "@/lib/information-agent/roundtrip-probe-token";
import { confirmInformationAgentSend } from "@/lib/information-agent-inbound/send-confirmation";
import { processDeliveryEvent } from "@/lib/information-agent-inbound/delivery-events";
import { captureFailure, recordEmailDeliveryEvent } from "@/lib/email-delivery-log";
import {
  storeUnroutedInboundMessage,
  type UnroutedInboundReason,
} from "@/lib/information-agent-inbound/unrouted-messages";
import {
  finalizeInboundContactOptOut,
  ignoreIfCaseClosed,
  insertOrLoadInboundMessage,
  recordInboundContactOptOut,
  loadInitiatorMission,
  updateInboundReplyCase,
  updateOpenInformationAgentCase,
} from "@/lib/information-agent-inbound/case-updates";
import { ConfigurationError } from "@/lib/api-errors";
import { readVerifiedResendWebhook } from "@/lib/resend-webhook";

import { detectWrongRecipientSignal } from "@/lib/information-agent-inbound/reply-intent";
import {
  applyWrongRecipient,
  closeSearchedAddressesAfterBounce,
  isAutopilotMission,
  stopAutopilotForUnverifiedWrongRecipient,
} from "@/lib/information-agent-inbound/wrong-recipient";
import { isAutomaticReply, replyMentionsLot } from "@/lib/information-agent-inbound/reply-signals";

const providerMessageIdSchema = z.object({ message_id: optionalText });

function parseProviderMessageId(data: unknown): string | null {
  const parsed = providerMessageIdSchema.safeParse(data);
  return parsed.success ? parsed.data.message_id : null;
}

/**
 * Rebonds et plaintes des emails de l'agent : écrits sur le registre de contacts, qui coupe l'envoi. Remise et échec :
 * notés sur le dossier et la mission seulement (« déjà informé » du pilote).
 */
const AGENT_DELIVERY_EVENTS = [
  "email.bounced",
  "email.complained",
  "email.delivered",
  "email.failed",
] as const;

/**
 * Évènements que ce webhook exige, à abonner dans Resend (l'onglet « Adresses » le vérifie) : les réponses
 * reçues, puis les rebonds, plaintes, remises et échecs. Les autres sont seulement écrits au journal des envois,
 * sauf `email.sent` : facultatif, il confirme un envoi « à vérifier » plus tôt que `email.delivered`.
 */
export const INFORMATION_AGENT_WEBHOOK_EVENTS: readonly string[] = [
  "email.received",
  ...AGENT_DELIVERY_EVENTS,
];

function isAgentDeliveryEvent<T extends { type: string }>(
  event: T,
): event is Extract<T, { type: (typeof AGENT_DELIVERY_EVENTS)[number] }> {
  return (AGENT_DELIVERY_EVENTS as readonly string[]).includes(event.type);
}

export async function processInformationAgentInboundWebhook({
  request,
  env = process.env,
  fetchImpl = fetch,
  deferProcessing = false,
  recordDelivery = recordEmailDeliveryEvent,
}: {
  request: Request;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  /** Journal des envois (`email_send_log`) : écrit les évènements de livraison, avant le registre de contacts. */
  recordDelivery?: (event: { type: string; created_at?: string; data?: unknown }) => Promise<void>;
  /** Persist the verified receipt and let the cron worker process attachments. */
  deferProcessing?: boolean;
}): Promise<InformationAgentInboundResult> {
  const apiKey = env.RESEND_API_KEY?.trim();
  const webhookSecret = env.RESEND_WEBHOOK_SECRET?.trim();
  const inboundDomain = env.INFORMATION_AGENT_INBOUND_DOMAIN?.trim().toLowerCase();
  if (!apiKey || !webhookSecret || !inboundDomain) {
    throw new ConfigurationError("Configuration de réception de l’agent incomplète.");
  }

  const event = await readVerifiedResendWebhook(request, webhookSecret);
  // Avant l'état de remise, qui retrouve le dossier par l'identifiant que cette confirmation enregistre.
  await confirmInformationAgentSend(event, env);
  const resend = new Resend(apiKey);
  // Évènements de livraison (remis, différé, échec, rebond, plainte) : le journal des envois, qui ne décide de
  // rien, passe APRÈS le traitement des rebonds et plaintes (3 s au plus). Sa panne remonte (500) une fois le
  // registre de contacts à jour, pour que le fournisseur rejoue l'évènement.
  const logDelivery = async () => {
    const logFailure = await captureFailure(() => recordDelivery(event));
    if (logFailure) throw logFailure.error;
  };
  if (isAgentDeliveryEvent(event)) {
    const processed = await processDeliveryEvent(event, env, async (delivery) => {
      await markInformationAgentCaseDelivery(delivery);
      if (delivery.status === "bounced") await closeSearchedAddressesAfterBounce(delivery.emailId);
    });
    await logDelivery();
    return processed;
  }
  if (event.type !== "email.received") {
    await logDelivery();
    return { accepted: true, ignored: true };
  }

  const probeSecret = informationAgentPortalSecret(env);
  const probe = probeSecret
    ? findRoundtripProbe([...event.data.to, ...event.data.received_for], inboundDomain, probeSecret)
    : null;
  if (probe) return settleRoundtripProbe({ probe, event, resend, env });
  if (isUnrecognizedRoundtripProbe(event, env)) return ignoreUnrecognizedRoundtripProbe();

  return ingestReceivedEmail({
    event,
    resend,
    inboundDomain,
    fetchImpl,
    deferProcessing,
  });
}

/**
 * L'expéditeur figure-t-il dans nos données (destinataire d'un dossier, ou fiche du registre) ? Seul un
 * tel expéditeur peut avoir une opposition à enregistrer : un inconnu n'a jamais été sollicité.
 */
async function isKnownInboundSender(senderEmail: string): Promise<boolean> {
  const { data: cases, error: caseError } = await supabaseAdmin
    .from("information_agent_cases")
    .select("id")
    .eq("normalized_recipient_email", senderEmail)
    .limit(1);
  if (caseError) throw caseError;
  if (cases?.length) return true;
  const { data: contacts, error: contactError } = await supabaseAdmin
    .from("information_agent_contacts")
    .select("id")
    .eq("normalized_email", senderEmail)
    .limit(1);
  if (contactError) throw contactError;
  return Boolean(contacts?.length);
}

/**
 * A message that reaches the inbound domain without an open case to file it under. It is never
 * dropped silently: it is kept for an administrator (`information_agent_unrouted_messages`: sender,
 * subject, date, a bounded text excerpt, the reason; no fact extraction, no reply), the reason is
 * logged (no address, no content), and an explicit request to stop contact from an authenticated
 * sender is recorded on that sender's address, since opposing is harmless for the person and must
 * hold on every channel (art. 21 GDPR).
 */
async function settleUnroutedInboundEmail({
  event,
  resend,
  reason,
  received,
}: {
  event: EmailReceivedEvent;
  resend: Resend;
  reason: UnroutedInboundReason;
  received?: ReceivedInboundEmail;
}): Promise<InformationAgentInboundResult> {
  let email = received;
  // Renseigné quand l'expéditeur de l'événement a déjà été cherché dans nos données.
  let senderKnown: boolean | null = null;
  if (!email) {
    // L'événement signé porte déjà l'expéditeur : lire le message chez Resend n'est utile que pour un
    // expéditeur connu. Un inconnu (le plus souvent du spam) ne coûte plus un appel d'API.
    const eventSender = normalizeEmail(typeof event.data.from === "string" ? event.data.from : "");
    if (eventSender && !(await isKnownInboundSender(eventSender))) {
      // Sans lecture chez Resend : expéditeur, objet, date et nombre de pièces viennent de l'événement
      // signé, pas d'extrait. Conservé 21 jours seulement (expéditeur inconnu).
      await storeUnroutedInboundMessage({
        providerEmailId: event.data.email_id,
        from: typeof event.data.from === "string" ? event.data.from : "",
        senderEmail: eventSender,
        subject: event.data.subject,
        receivedAt: event.data.created_at || event.created_at,
        reason,
        senderKnown: false,
        bodyText: null,
        authentication: null,
        attachmentCount: Array.isArray(event.data.attachments) ? event.data.attachments.length : 0,
        oppositionRecorded: false,
      });
      console.warn("[Information agent] Inbound email without an open case", {
        reason,
        providerEmailId: event.data.email_id,
        oppositionRecorded: false,
        fetched: false,
      });
      return { accepted: true, ignored: true, ignoredReason: reason, oppositionRecorded: false };
    }
    senderKnown = eventSender ? true : null;
    // Throwing makes the provider retry the delivery instead of losing a possible opposition.
    email = await readUnroutedInboundEmail(resend, event.data.email_id);
  }
  const senderEmail = normalizeEmail(email.from);
  const authentication = normalizeInboundSenderAuthentication(
    parseReceivedEmailExtras(email).authentication,
  );
  const unroutedBody = cleanInboundBody(email.text, email.html);
  const oppositionRecorded = Boolean(
    senderEmail && authentication.status === "pass" && detectOptOutWithoutOwnMessage(unroutedBody),
  );
  // L'opposition d'abord : elle prime sur la conservation du message et se rejoue sans effet de bord.
  if (oppositionRecorded && senderEmail) {
    await recordInboundContactOptOut(senderEmail, email.created_at || event.created_at);
  }
  await storeUnroutedInboundMessage({
    providerEmailId: event.data.email_id,
    from: email.from,
    senderEmail,
    subject: email.subject || event.data.subject,
    receivedAt: email.created_at || event.created_at,
    reason,
    senderKnown: senderKnown ?? (senderEmail ? await isKnownInboundSender(senderEmail) : false),
    bodyText: unroutedBody,
    authentication,
    attachmentCount: Array.isArray(event.data.attachments) ? event.data.attachments.length : 0,
    oppositionRecorded,
  });
  console.warn("[Information agent] Inbound email without an open case", {
    reason,
    providerEmailId: event.data.email_id,
    oppositionRecorded,
  });
  return { accepted: true, ignored: true, ignoredReason: reason, oppositionRecorded };
}

type TokenlessReply = { caseToken: string | null; received?: ReceivedInboundEmail };

/**
 * Réponse reçue sans jeton : son dossier, si l'expéditeur est authentifié et que son adresse exacte, avec ce que le
 * message cite, ne désigne qu'un dossier envoyé et encore ouvert (`chooseTokenlessReplyCase`). Le message n'est lu
 * chez le fournisseur que si cette adresse a un dossier ouvert ; `received` évite une seconde lecture à l'appelant. Une
 * opposition explicite est enregistrée ici, avant tout rattachement : elle ne dépend ni de l'état du dossier, ni de la
 * suite du traitement. Le libellé seul de notre lien attend la suite, qui connaît notre message.
 */
async function locateTokenlessReply({
  event,
  resend,
  inboundDomain,
}: {
  event: EmailReceivedEvent;
  resend: Resend;
  inboundDomain: string;
}): Promise<TokenlessReply> {
  const senderEmail = normalizeEmail(typeof event.data.from === "string" ? event.data.from : "");
  if (!senderEmail) return { caseToken: null };
  const cases = await loadTokenlessReplyCases({
    providerEmailId: event.data.email_id,
    senderEmail,
    receivedAt: event.data.created_at || event.created_at,
  });
  if (!cases) return { caseToken: null };
  const received = await readUnroutedInboundEmail(resend, event.data.email_id);
  const extras = parseReceivedEmailExtras(received);
  const authentication = normalizeInboundSenderAuthentication(extras.authentication);
  const caseToken = chooseTokenlessReplyCase(cases, citedCaseClues(received, inboundDomain));
  if (
    !caseToken ||
    normalizeEmail(received.from) !== senderEmail ||
    authentication.status !== "pass" ||
    collectInboundTokens([...extras.to, ...extras.received_for], inboundDomain).length > 0
  ) {
    return { caseToken: null, received };
  }
  if (detectOptOutWithoutOwnMessage(cleanInboundBody(received.text, received.html))) {
    await recordInboundContactOptOut(senderEmail, received.created_at || event.created_at);
  }
  return { caseToken, received };
}

/** Chaque message traité met à jour le délai après la réponse, sur tout le dossier. */
async function ingestReceivedEmail(
  input: Parameters<typeof readReceivedEmail>[0],
): Promise<InformationAgentInboundResult> {
  const result = await readReceivedEmail(input);
  // En file : le délai long est déjà posé (`readReceivedEmail`) ; la suite du traitement reclassera le message.
  if (result.caseId && result.processingStatus !== "queued") await recordReplyPause(result.caseId);
  return result;
}

async function readReceivedEmail({
  event,
  resend,
  inboundDomain,
  fetchImpl,
  assertJobLease,
  leaseId,
  deferProcessing = false,
  located,
}: {
  event: EmailReceivedEvent;
  resend: Resend;
  inboundDomain: string;
  fetchImpl: typeof fetch;
  assertJobLease?: InboundJobLeaseGuard;
  leaseId?: string;
  deferProcessing?: boolean;
  /** Message sans jeton dont l'appelant a déjà cherché le dossier. */
  located?: TokenlessReply;
}): Promise<InformationAgentInboundResult> {
  const unrouted = (reason: UnroutedInboundReason, received?: ReceivedInboundEmail) =>
    settleUnroutedInboundEmail({ event, resend, reason, received });
  const addresses = [...event.data.to, ...event.data.received_for];
  // Aucun jeton (et non plusieurs) : le contact a écrit à l'adresse d'expédition, pas à l'adresse de réponse de son
  // dossier.
  const tokenless = collectInboundTokens(addresses, inboundDomain).length
    ? null
    : (located ?? (await locateTokenlessReply({ event, resend, inboundDomain })));
  const token = tokenless ? tokenless.caseToken : findInboundToken(addresses, inboundDomain);
  if (!token) return unrouted("no_token", tokenless?.received);

  const { data: sharedCase, error: caseError } = await supabaseAdmin
    .from("information_agent_cases")
    .select("*")
    .eq("inbound_token", token)
    .maybeSingle();
  if (caseError) throw caseError;
  // The case disappears with its sale (about a day after the hearing): a late « STOP » still counts.
  if (!sharedCase) return unrouted("unknown_case");
  if (!["sending", "sent", "replied", "review"].includes(sharedCase.status)) {
    return unrouted("case_not_open");
  }

  const mission = await loadInitiatorMission(sharedCase);
  const received = tokenless?.received ?? (await readInboundEmail(resend, event.data.email_id));
  const receivedExtras = parseReceivedEmailExtras(received);
  const receivedTo = receivedExtras.to;
  const receivedFor = receivedExtras.received_for;
  const receivedTokens = collectInboundTokens([...receivedTo, ...receivedFor], inboundDomain);
  if (receivedTokens.length > 1 || (receivedTokens.length === 1 && receivedTokens[0] !== token)) {
    return unrouted("token_mismatch", received);
  }

  // Notre propre message, cité dans la réponse, est retiré : la suite ne lit que ce que le professionnel a écrit.
  const { bodyText: cleanedBody, receivedText } = cleanInboundReply(
    received.text,
    received.html,
    sharedCase.body_text,
    // Reconstruit sans savoir s'il est parti : un texte jamais envoyé n'est cité par personne.
    buildThankYouMessage({
      requestSubject: sharedCase.subject,
      requestSentAt: sharedCase.sent_at,
      recipientName: mission.recipient_name,
      saleSnapshot: mission.sale_snapshot,
    })?.bodyText,
  );
  const receivedAt = received.created_at || event.created_at;
  const senderEmail = normalizeEmail(received.from);
  const expectedRecipientEmail = normalizeEmail(sharedCase.normalized_recipient_email);
  const sender = inboundSenderOf(senderEmail, expectedRecipientEmail);
  const senderMatches = sender === "recipient";
  const senderAuthentication = normalizeInboundSenderAuthentication(receivedExtras.authentication);
  await ensureInboundJobLease(assertJobLease);
  const inboundMessage = await insertOrLoadInboundMessage({
    sharedCase,
    mission,
    providerMessageId: event.data.email_id,
    from: received.from,
    to: receivedTo.join(", "),
    subject: received.subject || `Re: ${sharedCase.subject}`,
    bodyText: cleanedBody,
    receivedAt,
    sender,
    senderAuthentication,
    providerMessageIdHeader:
      receivedExtras.message_id ?? parseProviderMessageId(event.data) ?? undefined,
    receivedFor,
    channel: tokenless ? TOKENLESS_REPLY_CHANNEL : undefined,
  });
  const { id: messageId, bodyText } = inboundMessage;
  if (!inboundMessage.duplicate) await recordReplyPause(sharedCase.id);
  const leaseFence = leaseId ? { leaseId, messageId } : undefined;
  // A worker may fetch a more complete provider result than the initial
  // receipt. Carry it into the next processing-state write without issuing a
  // separate stale-snapshot update for a duplicate delivery.
  let inboundMetadata = inboundMessage.duplicate
    ? mergeJsonObject(inboundMessage.metadata, {
        ...inboundSenderMetadata(sender),
        sender_authentication: senderAuthentication,
      })
    : inboundMessage.metadata;
  if (inboundMessage.duplicate && leaseId) {
    await updateInboundMessageMetadata(
      messageId,
      inboundMessage.metadata,
      inboundMetadata,
      leaseId,
    );
  }
  const existingProcessing = inboundProcessingState(inboundMetadata);
  const terminalStatus =
    existingProcessing?.status === "completed" ||
    existingProcessing?.status === "review" ||
    existingProcessing?.status === "ignored"
      ? existingProcessing.status
      : null;
  if (inboundMessage.duplicate && terminalStatus) {
    return {
      accepted: true,
      duplicate: true,
      caseId: sharedCase.id,
      messageId,
      processingStatus: terminalStatus,
    };
  }
  if (inboundMessage.duplicate && existingProcessing?.leaseId && !assertJobLease) {
    // A webhook replay must not bypass the queue worker's fenced checkpoint.
    // The durable job owns the active lease and will publish the next state.
    return {
      accepted: true,
      duplicate: true,
      caseId: sharedCase.id,
      messageId,
      processingStatus: "queued",
    };
  }

  // Réponse automatique (absence, accusé) : ni lue par le modèle, ni comptée comme une réponse.
  const automaticReply = isAutomaticReply({
    headers: receivedExtras.headers,
    subject: received.subject,
  });
  // Le jeton du dossier peut être transmis à n'importe qui : un tiers ne dépasse pas les pièces d'un dossier.
  const outsiderRoom =
    sender === "other" && senderAuthentication.status === "pass"
      ? await outsiderEvidenceRoom(sharedCase.id, messageId)
      : null;
  const { unreadReason: reviewReason, readingReason } = reviewReceivedReply({
    subject: received.subject,
    bodyText,
    receivedText,
    sender,
    outsiderUnread: !senderEmail || outsiderRoom === 0,
    senderAuthentication,
  });
  // Dossier envoyé par le pilote automatique (mission initiatrice marquée `trigger = autopilot`). Pour lui, un signal
  // fort reçu par le jeton de réponse du dossier vaut dans le sens protecteur même si l'expéditeur n'est pas vérifié
  // (relecture sécurité de la PR #553) : un envoi automatique ne doit pas continuer sur un « STOP » ou un « mauvais
  // destinataire » que l'authentification n'a pas pu confirmer.
  const autopilotCase = isAutopilotMission(mission);
  const verifiedSender = Boolean(
    senderEmail && senderMatches && senderAuthentication.status === "pass",
  );
  const optOutRequested = detectInformationAgentContactOptOut(bodyText);
  // Adresses à opposer : celle de l'expéditeur vérifié ; pour un collègue vérifié, la sienne et celle du contact, au
  // nom de qui il répond ; sinon, sur un dossier du pilote, l'adresse destinataire du dossier (jamais l'adresse d'un
  // expéditeur non vérifié).
  const verifiedColleague = sender === "same_structure" && senderAuthentication.status === "pass";
  const opposedEmails = !optOutRequested
    ? []
    : [
        verifiedSender || verifiedColleague ? senderEmail : null,
        verifiedColleague || (autopilotCase && !verifiedSender) ? expectedRecipientEmail : null,
      ].filter((email): email is string => Boolean(email));
  // « Mauvais destinataire » fort d'un expéditeur non vérifié sur un dossier du pilote : l'adresse du dossier est
  // exclue et le pilote s'arrête ; l'exclusion de la personne attend la confirmation d'un administrateur (bouton « Mauvais destinataire »).
  const unverifiedWrongRecipient =
    autopilotCase && !verifiedSender && detectWrongRecipientSignal(bodyText) === "strong";
  // Trace durable de l'aller-retour (elle survit à la purge de la vente) : la base ne l'écrit que si la réponse remplit
  // les conditions de preuve (public.information_agent_roundtrip_reply_proofs). Réponse automatique : jamais.
  if (!automaticReply && verifiedSender && !tokenless) await recordRoundtripReplyProof(messageId);

  if (deferProcessing) {
    const initialClosedStatus = await ignoreIfCaseClosed(sharedCase.id, messageId, leaseId);
    if (initialClosedStatus) {
      // A closed case takes no more facts, but an opposition is honoured on every channel.
      for (const email of opposedEmails) await recordInboundContactOptOut(email, receivedAt);
      inboundMetadata = mergeJsonObject(inboundMetadata, {
        processing_ignored_case_status: initialClosedStatus,
      });
      await updateInboundProcessingState(
        messageId,
        inboundMetadata,
        {
          status: "ignored",
          attempts: existingProcessing?.attempts ?? 0,
          providerEmailId: event.data.email_id,
          queuedAt: existingProcessing?.queuedAt ?? receivedAt,
          reason: "case_closed",
        },
        leaseId,
      );
      return {
        accepted: true,
        caseId: sharedCase.id,
        messageId,
        factCount: 0,
        attachmentCount: 0,
        processingStatus: "ignored",
      };
    }

    if (automaticReply) {
      return ignoreAutomaticInboundReply({
        sharedCaseId: sharedCase.id,
        messageId,
        providerEmailId: event.data.email_id,
        receivedAt,
        inboundMetadata,
        processing: existingProcessing,
        leaseId,
        assertJobLease,
      });
    }

    if (opposedEmails.length) {
      return finalizeInboundContactOptOut({
        sharedCase,
        messageId,
        providerEmailId: event.data.email_id,
        receivedAt,
        opposedEmails,
        inboundMetadata,
        processing: existingProcessing,
        leaseFence,
        leaseId,
        assertJobLease,
      });
    }

    // The case address is a routing key, not proof that the sender or the
    // provider's authentication result is safe for automatic extraction.
    if (reviewReason) {
      await ensureInboundJobLease(assertJobLease);
      if (reviewReason === "wrong_recipient") {
        await applyWrongRecipient({ caseId: sharedCase.id, source: "reply" });
      } else if (unverifiedWrongRecipient) {
        await stopAutopilotForUnverifiedWrongRecipient(sharedCase.id);
      }
      const caseUpdated = await updateOpenInformationAgentCase(
        sharedCase.id,
        {
          status: "review",
          replied_at: receivedAt,
          metadata: mergeJsonObject(sharedCase.metadata, {
            last_inbound_email_id: event.data.email_id,
            last_inbound_sender_matches_recipient: senderMatches,
            last_inbound_sender_authentication_status: senderAuthentication.status,
          }),
        },
        sharedCase.updated_at,
        leaseFence,
      );
      await updateInboundProcessingState(
        messageId,
        inboundMetadata,
        {
          status: "review",
          attempts: existingProcessing?.attempts ?? 0,
          providerEmailId: event.data.email_id,
          queuedAt: existingProcessing?.queuedAt ?? receivedAt,
          reason: caseUpdated ? reviewReason : "case_closed_during_processing",
        },
        leaseId,
      );
      return {
        accepted: true,
        caseId: sharedCase.id,
        messageId,
        factCount: 0,
        attachmentCount: 0,
        processingStatus: "review",
      };
    }

    if (!inboundMessage.duplicate) {
      await updateInboundProcessingState(
        messageId,
        inboundMetadata,
        {
          status: "queued",
          attempts: existingProcessing?.attempts ?? 0,
          providerEmailId: event.data.email_id,
          queuedAt: existingProcessing?.queuedAt ?? receivedAt,
          attachmentLinkExpiresAt: new Date(
            Date.parse(receivedAt) + INBOUND_ATTACHMENT_LINK_TTL_MS,
          ).toISOString(),
        },
        leaseId,
      );
    }
    await enqueueInformationAgentInboundJob({
      messageId,
      caseId: sharedCase.id,
      providerEmailId: event.data.email_id,
      receivedAt,
    });
    return {
      accepted: true,
      caseId: sharedCase.id,
      messageId,
      factCount: 0,
      attachmentCount: 0,
      processingStatus: "queued",
    };
  }

  await ensureInboundJobLease(assertJobLease);
  inboundMetadata = await updateInboundProcessingState(
    messageId,
    inboundMetadata,
    {
      status: "processing",
      attempts: (existingProcessing?.attempts ?? 0) + 1,
      providerEmailId: event.data.email_id,
      queuedAt: existingProcessing?.queuedAt ?? receivedAt,
      startedAt: new Date().toISOString(),
      attachmentLinkExpiresAt: new Date(
        Date.parse(receivedAt) + INBOUND_ATTACHMENT_LINK_TTL_MS,
      ).toISOString(),
    },
    leaseId,
  );
  await ensureInboundJobLease(assertJobLease);
  const initialClosedStatus = await ignoreIfCaseClosed(sharedCase.id, messageId, leaseId);
  if (initialClosedStatus) {
    inboundMetadata = mergeJsonObject(inboundMetadata, {
      processing_ignored_case_status: initialClosedStatus,
    });
    await ensureInboundJobLease(assertJobLease);
    await updateInboundProcessingState(
      messageId,
      inboundMetadata,
      {
        status: "ignored",
        attempts: inboundProcessingState(inboundMetadata)?.attempts ?? 1,
        providerEmailId: event.data.email_id,
        queuedAt: existingProcessing?.queuedAt ?? receivedAt,
        reason: "case_closed",
      },
      leaseId,
    );
    return {
      accepted: true,
      caseId: sharedCase.id,
      messageId,
      factCount: 0,
      attachmentCount: 0,
      processingStatus: "ignored",
    };
  }

  if (automaticReply) {
    return ignoreAutomaticInboundReply({
      sharedCaseId: sharedCase.id,
      messageId,
      providerEmailId: event.data.email_id,
      receivedAt,
      inboundMetadata,
      processing: inboundProcessingState(inboundMetadata),
      leaseId,
      assertJobLease,
    });
  }

  if (opposedEmails.length) {
    return finalizeInboundContactOptOut({
      sharedCase,
      messageId,
      providerEmailId: event.data.email_id,
      receivedAt,
      opposedEmails,
      inboundMetadata,
      processing: inboundProcessingState(inboundMetadata),
      leaseFence,
      leaseId,
      assertJobLease,
    });
  }

  // The case address is a routing key, not proof that the sender or the
  // provider's authentication result is safe for automatic extraction.
  if (reviewReason) {
    await ensureInboundJobLease(assertJobLease);
    if (reviewReason === "wrong_recipient") {
      await applyWrongRecipient({ caseId: sharedCase.id, source: "reply" });
    } else if (unverifiedWrongRecipient) {
      await stopAutopilotForUnverifiedWrongRecipient(sharedCase.id);
    }
    const caseUpdated = await updateOpenInformationAgentCase(
      sharedCase.id,
      {
        status: "review",
        replied_at: receivedAt,
        metadata: mergeJsonObject(sharedCase.metadata, {
          last_inbound_email_id: event.data.email_id,
          last_inbound_sender_matches_recipient: senderMatches,
          last_inbound_sender_authentication_status: senderAuthentication.status,
        }),
      },
      sharedCase.updated_at,
      leaseFence,
    );
    if (!caseUpdated) {
      await updateInboundProcessingState(
        messageId,
        inboundMetadata,
        {
          status: "review",
          attempts: inboundProcessingState(inboundMetadata)?.attempts ?? 1,
          providerEmailId: event.data.email_id,
          queuedAt: existingProcessing?.queuedAt ?? receivedAt,
          reason: "case_closed_during_processing",
        },
        leaseId,
      );
      return {
        accepted: true,
        caseId: sharedCase.id,
        messageId,
        factCount: 0,
        attachmentCount: 0,
        processingStatus: "review",
      };
    }
    await updateInboundProcessingState(
      messageId,
      inboundMetadata,
      {
        status: "review",
        attempts: inboundProcessingState(inboundMetadata)?.attempts ?? 1,
        providerEmailId: event.data.email_id,
        queuedAt: existingProcessing?.queuedAt ?? receivedAt,
        reason: reviewReason,
      },
      leaseId,
    );
    return {
      accepted: true,
      caseId: sharedCase.id,
      messageId,
      factCount: 0,
      attachmentCount: 0,
      processingStatus: "review",
    };
  }

  try {
    await ensureInboundJobLease(assertJobLease);
    const { attachments, truncated } = await fetchInboundAttachments(resend, event.data.email_id);
    // Une place est gardée pour le corps du message, lui aussi lu par l'IA.
    const accepted =
      outsiderRoom === null ? attachments : attachments.slice(0, Math.max(0, outsiderRoom - 1));
    const { stored: storedAssets, rejected } = await storeInboundAttachments({
      attachments: accepted,
      sharedCase,
      messageId,
      fetchImpl,
      outsider: outsiderRoom !== null,
      assertJobLease,
      leaseId,
    });
    await ensureInboundJobLease(assertJobLease);
    if (truncated)
      rejected.push({
        filename: "Lot de pièces jointes",
        reason: "Plus de 500 pièces jointes : traitement partiel, contrôle manuel requis",
      });
    if (accepted.length < attachments.length)
      rejected.push({
        filename: "Pièces non gardées",
        reason: `Expéditeur tiers : ${attachments.length - accepted.length} pièce(s) au-delà du plafond de ${OUTSIDER_EVIDENCE_CAP} par dossier`,
      });
    const recordRejected = async () => {
      const previousInboundMetadata = inboundMetadata;
      inboundMetadata = mergeJsonObject(inboundMetadata, {
        imported_manually: false,
        content_trust: "untrusted",
        sender_matches_recipient: senderMatches,
        rejected_attachment_count: rejected.length,
        rejected_attachments: rejected.slice(0, 50),
      });
      await updateInboundMessageMetadata(
        messageId,
        previousInboundMetadata,
        inboundMetadata,
        leaseId,
      );
    };
    if (rejected.length) await recordRejected();
    await ensureInboundJobLease(assertJobLease);
    const closedStatus = await ignoreIfCaseClosed(sharedCase.id, messageId, leaseId);
    if (closedStatus) {
      inboundMetadata = mergeJsonObject(inboundMetadata, {
        processing_ignored_case_status: closedStatus,
      });
      await ensureInboundJobLease(assertJobLease);
      await updateInboundProcessingState(
        messageId,
        inboundMetadata,
        {
          status: "ignored",
          attempts: inboundProcessingState(inboundMetadata)?.attempts ?? 1,
          providerEmailId: event.data.email_id,
          queuedAt: existingProcessing?.queuedAt ?? receivedAt,
          reason: "case_closed",
        },
        leaseId,
      );
      return {
        accepted: true,
        caseId: sharedCase.id,
        messageId,
        factCount: 0,
        attachmentCount: 0,
        processingStatus: "ignored",
      };
    }
    const replyText = replyTextForExtraction(bodyText);
    const extractedFacts = extractInformationAgentFacts(bodyText, receivedAt);
    // Vente à plusieurs lots et réponse sans numéro de lot : ce qui en est tiré ne peut pas être
    // rattaché à un lot. Les propositions restent en relecture, marquées « lot non identifié ».
    await ensureInboundJobLease(assertJobLease);
    const lotUnidentified =
      extractedFacts.length + storedAssets.length > 0 &&
      !replyMentionsLot(replyText) &&
      (await saleHasSeveralLots(sharedCase.sale_id));
    await ensureInboundJobLease(assertJobLease);
    await persistFactCandidates({
      sharedCase,
      messageId,
      facts: extractedFacts,
      assets: storedAssets,
      assertJobLease,
      leaseId,
      lotUnidentified,
    });
    // Create the body asset only after deterministic candidates are durable.
    // The storage trigger can start the semantic worker immediately; writing
    // the candidates first lets the worker skip any facts already extracted
    // from the same reply.
    await ensureInboundJobLease(assertJobLease);
    const body = await persistInboundBodyEvidence({
      bodyText,
      sharedCase,
      messageId,
      providerEmailId: event.data.email_id,
      outsider: outsiderRoom !== null,
      assertJobLease,
      leaseId,
    });
    if (body.rejected.length) {
      rejected.unshift(...body.rejected);
      await ensureInboundJobLease(assertJobLease);
      await recordRejected();
    }

    const now = new Date().toISOString();
    const hasEvidence = Boolean(
      body.stored.length || extractedFacts.length || storedAssets.length || rejected.length,
    );
    // P4-12: a reply that is neither a recognised opposition nor a recognised agreement/answer
    // is never closed automatically: a human reads it.
    const replyIntent = classifyInformationAgentReplyIntent(bodyText, {
      hasEvidence,
      hasAnswer: Boolean(extractedFacts.length || storedAssets.length || rejected.length),
    });
    const hasReviewableEvidence =
      hasEvidence || replyIntent === "ambiguous" || readingReason !== null;
    await ensureInboundJobLease(assertJobLease);
    const caseUpdated = await updateInboundReplyCase({
      sharedCase,
      hasReviewableEvidence,
      replied_at: receivedAt,
      failure_reason: null,
      metadata: mergeJsonObject(sharedCase.metadata, {
        last_inbound_email_id: event.data.email_id,
        last_inbound_sender_matches_recipient: senderMatches,
        last_inbound_sender_authentication_status: senderAuthentication.status,
        last_inbound_reply_intent: replyIntent,
        last_inbound_lot_unidentified: lotUnidentified,
      }),
      expectedUpdatedAt: sharedCase.updated_at,
      leaseFence,
    });
    if (!caseUpdated) {
      await updateInboundProcessingState(
        messageId,
        inboundMetadata,
        {
          status: "review",
          attempts: inboundProcessingState(inboundMetadata)?.attempts ?? 1,
          providerEmailId: event.data.email_id,
          queuedAt: existingProcessing?.queuedAt ?? receivedAt,
          reason: "case_closed_during_processing",
        },
        leaseId,
      );
      return {
        accepted: true,
        caseId: sharedCase.id,
        messageId,
        factCount: extractedFacts.length + storedAssets.length,
        attachmentCount: storedAssets.length,
        processingStatus: "review",
      };
    }

    await ensureInboundJobLease(assertJobLease);
    const missionUpdateQuery = supabaseAdmin
      .from("information_agent_missions")
      .update({
        status: "replied",
        replied_at: receivedAt,
        updated_at: now,
        ...(leaseFence ? { metadata: addInboundLeaseFence(mission.metadata, leaseFence) } : {}),
      })
      .eq("case_id", sharedCase.id)
      .in("status", ["sent", "subscribed", "replied"]);
    if (leaseId && mission.updated_at) {
      const { data: updatedMission, error: updateMissionsError } = await missionUpdateQuery
        .eq("updated_at", mission.updated_at)
        .select("id")
        .maybeSingle();
      if (updateMissionsError) throw updateMissionsError;
      if (!updatedMission?.id) throw new InformationAgentInboundLeaseLostError();
    } else {
      const { error: updateMissionsError } = await missionUpdateQuery;
      if (updateMissionsError) throw updateMissionsError;
    }

    const processingStatus = hasReviewableEvidence ? "review" : "completed";
    await ensureInboundJobLease(assertJobLease);
    await updateInboundProcessingState(
      messageId,
      inboundMetadata,
      {
        status: processingStatus,
        attempts: inboundProcessingState(inboundMetadata)?.attempts ?? 1,
        providerEmailId: event.data.email_id,
        queuedAt: existingProcessing?.queuedAt ?? receivedAt,
        completedAt: now,
        reason:
          processingStatus === "review"
            ? (readingReason ??
              (replyIntent === "ambiguous"
                ? "ambiguous_reply_review"
                : lotUnidentified
                  ? "unidentified_lot_review"
                  : "candidate_or_attachment_review"))
            : undefined,
      },
      leaseId,
    );

    return {
      accepted: true,
      caseId: sharedCase.id,
      messageId,
      factCount: extractedFacts.length + storedAssets.length,
      attachmentCount: storedAssets.length,
      processingStatus,
    };
  } catch (error) {
    if (error instanceof InformationAgentInboundLeaseLostError) throw error;
    const currentProcessing = inboundProcessingState(inboundMetadata);
    await updateInboundProcessingState(
      messageId,
      inboundMetadata,
      {
        status: "failed",
        attempts: currentProcessing?.attempts ?? 1,
        providerEmailId: event.data.email_id,
        queuedAt: currentProcessing?.queuedAt ?? receivedAt,
        failedAt: new Date().toISOString(),
        nextAttemptAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        lastError: boundedInboundError(error),
      },
      leaseId,
    );
    // Une vraie réponse, même si aucun essai n'aboutit.
    await recordReplyPause(sharedCase.id);
    throw error;
  }
}

/** Réponse automatique : consignée comme ignorée, le dossier reste ouvert à la vraie réponse. */
/**
 * Trace durable de la preuve d'aller-retour (`record_information_agent_roundtrip_reply_proof`). Une panne n'arrête pas
 * le traitement de la réponse : la trace est secondaire, la preuve se recalcule aussi à la volée tant que le dossier
 * existe, et le webhook ne doit pas échouer pour elle (le fournisseur rejouerait toute la réponse). Journalisée.
 */
async function recordRoundtripReplyProof(messageId: string): Promise<void> {
  const { error } = await supabaseAdmin.rpc("record_information_agent_roundtrip_reply_proof", {
    p_message_id: messageId,
  });
  if (error) {
    console.error(
      JSON.stringify({
        scope: "information-agent-inbound",
        level: "error",
        event: "roundtrip_reply_proof_failed",
        code: error.code ?? null,
      }),
    );
  }
}

async function ignoreAutomaticInboundReply({
  sharedCaseId,
  messageId,
  providerEmailId,
  receivedAt,
  inboundMetadata,
  processing,
  leaseId,
  assertJobLease,
}: {
  sharedCaseId: string;
  messageId: string;
  providerEmailId: string;
  receivedAt: string;
  inboundMetadata: Json;
  processing: ReturnType<typeof inboundProcessingState>;
  leaseId?: string;
  assertJobLease?: InboundJobLeaseGuard;
}): Promise<InformationAgentInboundResult> {
  await ensureInboundJobLease(assertJobLease);
  await updateInboundProcessingState(
    messageId,
    inboundMetadata,
    {
      status: "ignored",
      attempts: processing?.attempts ?? 0,
      providerEmailId,
      queuedAt: processing?.queuedAt ?? receivedAt,
      reason: "auto_reply",
    },
    leaseId,
  );
  return {
    accepted: true,
    caseId: sharedCaseId,
    messageId,
    factCount: 0,
    attachmentCount: 0,
    processingStatus: "ignored",
  };
}

/** La vente compte-t-elle plusieurs lots ? (drapeau `multi_lot_sale` posé par la collecte) */
async function saleHasSeveralLots(saleId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("auction_sales")
    .select("quality_flags")
    .eq("id", saleId)
    .maybeSingle();
  if (error) throw error;
  return Array.isArray(data?.quality_flags) && data.quality_flags.includes("multi_lot_sale");
}

const RECOVERY_BATCH = 5;
/** Après une panne passagère du fournisseur ou de la base. */
const RECOVERY_RETRY_MS = 10 * 60 * 1000;
/** Quatre heures d'essais au moins : au-delà, le message est laissé à un administrateur. */
const RECOVERY_MAX_ATTEMPTS = 24;

/**
 * Reprend les messages reçus sans jeton avant que le rattachement par l'adresse de l'expéditeur n'existe : ceux dont
 * l'expéditeur authentifié désigne un seul dossier suivent le chemin normal d'une réponse, relus chez le fournisseur
 * par leur identifiant. Rejouable : un message déjà enregistré retrouve son dossier et n'est pas dupliqué. Message
 * effacé chez le fournisseur, ou trop d'essais en échec : il reste à traiter à la main, et l'écran le dit.
 */
export async function recoverUnroutedInboundMessages({
  env = process.env,
  fetchImpl = fetch,
  now = new Date(),
}: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; now?: Date } = {}): Promise<{
  attached: number;
  notAttachable: number;
  unavailable: number;
  exhausted: number;
  failed: number;
}> {
  const { apiKey, inboundDomain } = inboundReplayConfig(env);
  const { data: rows, error } = await supabaseAdmin
    .from("information_agent_unrouted_messages")
    .select("id,provider_email_id,sender_email,received_at,recovery_attempts")
    .eq("status", "pending")
    .eq("reason", "no_token")
    .eq("sender_authentication", "pass")
    .not("sender_email", "is", null)
    .is("recovery_status", null)
    .or(
      `recovery_checked_at.is.null,recovery_checked_at.lt.${new Date(now.getTime() - RECOVERY_RETRY_MS).toISOString()}`,
    )
    .order("received_at", { ascending: true })
    .limit(RECOVERY_BATCH);
  if (error) throw error;

  const resend = new Resend(apiKey);
  const summary = { attached: 0, notAttachable: 0, unavailable: 0, exhausted: 0, failed: 0 };
  for (const row of rows ?? []) {
    const settle = async (values: UnroutedRecoveryUpdate) => {
      const { error: updateError } = await supabaseAdmin
        .from("information_agent_unrouted_messages")
        .update({ ...values, recovery_checked_at: now.toISOString() })
        .eq("id", row.id)
        .eq("status", "pending");
      if (updateError) throw updateError;
    };
    try {
      const event = replayedInboundEvent({
        providerEmailId: row.provider_email_id,
        receivedAt: row.received_at,
        from: row.sender_email ?? "",
        to: [],
      });
      const located = await locateTokenlessReply({ event, resend, inboundDomain });
      const result = located.caseToken
        ? await ingestReceivedEmail({
            event,
            resend,
            inboundDomain,
            fetchImpl,
            deferProcessing: true,
            located,
          })
        : null;
      if (result?.caseId) {
        await settle({
          recovery_status: "attached",
          recovered_case_id: result.caseId,
          status: "handled",
          handled_at: now.toISOString(),
        });
        summary.attached += 1;
      } else {
        await settle({ recovery_status: "not_attachable" });
        summary.notAttachable += 1;
      }
    } catch (recoveryError) {
      if (recoveryError instanceof InboundEmailReadError && recoveryError.gone) {
        await settle({ recovery_status: "provider_unavailable" });
        summary.unavailable += 1;
        continue;
      }
      console.error(
        JSON.stringify({
          scope: "information-agent-inbound",
          level: "error",
          event: "unrouted_recovery_failed",
          messageId: row.id,
          errorName: recoveryError instanceof Error ? recoveryError.name : "Error",
        }),
      );
      const attempts = row.recovery_attempts + 1;
      const exhausted = attempts >= RECOVERY_MAX_ATTEMPTS;
      await settle({
        recovery_attempts: attempts,
        ...(exhausted ? { recovery_status: "attempts_exhausted" } : {}),
      });
      summary[exhausted ? "exhausted" : "failed"] += 1;
    }
  }
  return summary;
}

type UnroutedRecoveryUpdate =
  Database["public"]["Tables"]["information_agent_unrouted_messages"]["Update"];

function inboundReplayConfig(env: NodeJS.ProcessEnv): { apiKey: string; inboundDomain: string } {
  const apiKey = env.RESEND_API_KEY?.trim();
  const inboundDomain = env.INFORMATION_AGENT_INBOUND_DOMAIN?.trim().toLowerCase();
  if (!apiKey || !inboundDomain) {
    throw new ConfigurationError("Configuration de reprise de l’agent incomplète.");
  }
  return { apiKey, inboundDomain };
}

type InformationAgentInboundQueueOptions = {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: Date;
  limit?: number;
};

/**
 * Replays durable inbound receipts with a fresh Resend attachment listing.
 * The webhook intentionally does not follow links from the email body; only
 * provider attachment URLs returned by Resend are downloaded here.
 */
export async function runInformationAgentInboundQueue({
  env = process.env,
  fetchImpl = fetch,
  now = new Date(),
  limit = 5,
}: InformationAgentInboundQueueOptions = {}): Promise<Record<string, unknown>> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw new Error("Inbound queue batch size must be between 1 and 10");
  }
  const { apiKey, inboundDomain } = inboundReplayConfig(env);

  const { data: jobs, error: claimError } = await supabaseAdmin.rpc(
    "claim_information_agent_inbound_jobs",
    { p_limit: limit, p_now: now.toISOString() },
  );
  if (claimError) throw claimError;

  const resend = new Resend(apiKey);
  let completed = 0;
  let reviewed = 0;
  let ignored = 0;
  let failed = 0;
  let expiredLinkRisk = 0;
  let staleLease = 0;
  const errors: string[] = [];

  for (const job of jobs ?? []) {
    if (
      Date.parse(job.attachment_link_expires_at) - now.getTime() <=
      INBOUND_ATTACHMENT_LINK_TTL_MS / 5
    ) {
      expiredLinkRisk++;
    }
    try {
      const assertJobLease = () => renewInformationAgentInboundJobLease(job, new Date());
      if (!(await assertJobLease())) {
        staleLease++;
        continue;
      }
      const { data: sharedCase, error: caseError } = await supabaseAdmin
        .from("information_agent_cases")
        .select("*")
        .eq("id", job.case_id)
        .maybeSingle();
      if (caseError) throw caseError;
      if (!sharedCase) throw new Error("Inbound job case not found");

      // A case can be closed after the verified receipt is queued. Keep the
      // message checkpoint in sync with the durable job before retiring it so
      // the admin view never shows a permanently queued reply.
      if (!["sending", "sent", "replied", "review"].includes(sharedCase.status)) {
        if (!(await assertJobLease())) {
          staleLease++;
          continue;
        }
        await markInboundMessageIgnored({
          messageId: job.message_id,
          providerEmailId: job.provider_email_id,
          queuedAt: job.created_at,
          caseStatus: sharedCase.status,
          leaseId: job.lease_id ?? undefined,
        });
        if (!(await settleInformationAgentInboundJob(job, "ignored"))) {
          staleLease++;
          continue;
        }
        ignored++;
        continue;
      }

      const result = await ingestReceivedEmail({
        event: replayEventForInboundJob(job, sharedCase.inbound_token, inboundDomain),
        resend,
        inboundDomain,
        fetchImpl,
        assertJobLease,
        leaseId: job.lease_id ?? undefined,
      });
      const status: "completed" | "review" | "ignored" =
        result.processingStatus === "completed" || result.processingStatus === "review"
          ? result.processingStatus
          : result.processingStatus === "ignored" || result.ignored
            ? "ignored"
            : "review";
      if (!(await settleInformationAgentInboundJob(job, status))) {
        staleLease++;
        continue;
      }
      if (status === "completed") completed++;
      else if (status === "review") reviewed++;
      else if (status === "ignored") ignored++;
      else {
        failed++;
        errors.push(`Message ${job.provider_email_id}: statut inattendu ${status}`);
      }
    } catch (error) {
      const message = boundedInboundError(error);
      errors.push(`Message ${job.provider_email_id}: ${message}`);
      try {
        if (!(await failInformationAgentInboundJob(job, message, now))) {
          staleLease++;
          errors.pop();
          continue;
        }
        failed++;
      } catch (settleError) {
        failed++;
        errors.push(`File ${job.provider_email_id}: ${boundedInboundError(settleError)}`);
      }
    }
  }

  return {
    claimed: jobs?.length ?? 0,
    completed,
    reviewed,
    ignored,
    failed,
    staleLease,
    expiredLinkRisk,
    errors,
  };
}
