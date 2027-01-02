import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";
import { INFORMATION_AGENT_REPLY_PAUSE_DAYS } from "@/lib/information-agent-compliance";
import {
  isHandledAsRefusal,
  isIgnoredAutomaticReply,
  isPortalDeposit,
} from "@/lib/information-agent/auto-publication-policy";
import { mentionsDoNotPublish } from "@/lib/information-agent/auto-publication-text";
import { AUTOPILOT_LONG_REPLY_PAUSE_DAYS } from "@/lib/information-agent/autopilot-rules";
import { retryRacedUpdate } from "@/lib/information-agent/raced-update";
import { replyObjection, replyOwnText } from "@/lib/information-agent/reply-objection";
import { withoutLegalNotice } from "@/lib/information-agent-inbound/legal-notice";
import {
  detectReferralToColleague,
  detectRefusalToAnswer,
  hasSetAsideLegalNotice,
} from "@/lib/information-agent-inbound/reply-intent";

/**
 * Délai après la réponse du professionnel, court (`INFORMATION_AGENT_REPLY_PAUSE_DAYS`) ou long. SEULE définition : il est
 * calculé sur tout le dossier à chaque message reçu ou traité, et inscrit sur la demande (`metadata.reply_pause_days`).
 * Le délai par destinataire (`recipient-cooldown.ts`) et la pause du pilote (`autopilot-facts.ts`) ne lisent que cette
 * valeur : elle survit à la suppression de la vente, les messages non. Absente : délai long.
 */

/** Motifs de relecture d'un message qui reste une réponse du professionnel. Tout autre motif : délai long. */
const ORDINARY_REVIEW_REASONS: ReadonlySet<unknown> = new Set([
  "candidate_or_attachment_review",
  "unidentified_lot_review",
  "ambiguous_reply_review",
  "sale_status_change",
  "text_in_own_message",
]);

type CaseMessage = {
  direction: string;
  message_kind: string;
  subject: string;
  body_text: string;
  received_at: string | null;
  metadata: unknown;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Réponse ordinaire du professionnel : elle ramène le délai. Dans le doute, non. */
function shortensPause(reply: CaseMessage, requestSubject: string): boolean {
  const metadata = record(reply.metadata);
  const written = replyOwnText(reply, requestSubject);
  // Une mention de confidentialité ou de protection des données, sous la signature, n'est pas une demande.
  const text = withoutLegalNotice(written);
  if (isPortalDeposit(metadata) && metadata?.sender_matches_recipient !== true) return false;
  if (isHandledAsRefusal(metadata) || replyObjection(text)) return false;
  if (detectRefusalToAnswer(text) || detectReferralToColleague(text)) return false;

  // Une réponse déposée ou saisie n'a pas de traitement de réception.
  const processing = record(metadata?.inbound_processing);
  if (!processing) return true;
  if (processing.status === "completed") return processing.reason == null;
  if (processing.status !== "review") return false;
  // La mention explique ce motif ; sinon, la demande était hors du corps gardé.
  if (processing.reason === "publication_wording") {
    return hasSetAsideLegalNotice(written) || mentionsDoNotPublish(written);
  }
  return ORDINARY_REVIEW_REASONS.has(processing.reason);
}

/** Opposition ou demande de droit possible, qu'aucun administrateur n'a encore traitée. */
function awaitsObjectionReview({ metadata }: CaseMessage): boolean {
  const values = record(metadata);
  const processing = record(values?.inbound_processing);
  return (
    processing?.status === "review" &&
    processing.reason === "possible_opposition" &&
    !values?.admin_handled_at
  );
}

/** Reçu, pas encore trié : ce peut être une absence automatique. Une lecture en échec (`failed`) vient après ce tri. */
function awaitsReading({ metadata }: CaseMessage): boolean {
  const status = record(record(metadata)?.inbound_processing)?.status;
  return status === "queued" || status === "processing";
}

/** Ce que les messages d'un dossier disent du délai. Nul : aucune réponse (une absence automatique n'en est pas une). */
function replyPauseOf(messages: readonly CaseMessage[]) {
  const requests = messages.filter(
    (message) => message.direction === "outbound" && message.message_kind === "initial",
  );
  const replies = messages.filter(
    (message) => message.direction !== "outbound" && !isIgnoredAutomaticReply(message.metadata),
  );
  if (!replies.length) return null;
  const announced =
    requests.length > 0 &&
    requests.every(
      ({ metadata }) =>
        record(metadata)?.announced_reply_pause_days === INFORMATION_AGENT_REPLY_PAUSE_DAYS,
    );
  const short = announced && replies.every((reply) => shortensPause(reply, requests[0]!.subject));
  return {
    days: short ? INFORMATION_AGENT_REPLY_PAUSE_DAYS : AUTOPILOT_LONG_REPLY_PAUSE_DAYS,
    awaitsReview: replies.some(awaitsObjectionReview),
    // Un message en file pose le délai long, sans valoir réponse.
    repliedAt: Math.max(
      0,
      ...replies
        .filter((reply) => !awaitsReading(reply))
        .map(({ received_at }) => Date.parse(received_at ?? "") || 0),
    ),
  };
}

/**
 * Inscrit sur les demandes du dossier le délai après la réponse, sa date et l'attente d'une relecture. La date est aussi
 * écrite ici parce qu'une réponse mise en relecture ne la porte que sur le dossier.
 */
export async function recordReplyPause(caseId: string): Promise<void> {
  await retryRacedUpdate(async () => {
    // Demandes d'abord : un message arrivé ensuite fait échouer l'écriture concurrente, pas celle-ci.
    const missions = await supabaseAdmin
      .from("information_agent_missions")
      .select("id,metadata,replied_at,updated_at")
      .eq("case_id", caseId);
    if (missions.error) throw missions.error;
    const messages = await supabaseAdmin
      .from("information_agent_messages")
      .select("direction,message_kind,subject,body_text,received_at,metadata")
      .eq("case_id", caseId);
    if (messages.error) throw messages.error;
    const pause = replyPauseOf(messages.data ?? []);
    let raced = false;
    for (const mission of missions.data ?? []) {
      const { reply_pause_days, reply_awaits_review, ...metadata } = record(mission.metadata) ?? {};
      const repliedAt = Math.max(pause?.repliedAt ?? 0, Date.parse(mission.replied_at ?? "") || 0);
      const unchanged =
        reply_pause_days === pause?.days &&
        (reply_awaits_review === true) === (pause?.awaitsReview ?? false) &&
        repliedAt === (Date.parse(mission.replied_at ?? "") || 0);
      if (unchanged) continue;
      const { data, error } = await supabaseAdmin
        .from("information_agent_missions")
        .update({
          metadata: {
            ...metadata,
            ...(pause ? { reply_pause_days: pause.days } : {}),
            ...(pause?.awaitsReview ? { reply_awaits_review: true } : {}),
          } as Json,
          ...(repliedAt ? { replied_at: new Date(repliedAt).toISOString() } : {}),
        })
        .eq("id", mission.id)
        .eq("updated_at", mission.updated_at)
        .select("id");
      if (error) throw error;
      if (!data?.length) raced = true;
    }
    return raced;
  });
}
