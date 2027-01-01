import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { informationAgentSenderAddress } from "@/lib/information-agent-inbound/delivery-events";
import { normalizeEmail } from "@/lib/information-agent-inbound/text";
import { taggedInformationAgentCase } from "@/lib/information-agent/send-confirmation";
import type { ResendWebhookEvent } from "@/lib/resend-webhook";

/**
 * Resend annonce qu'un message de l'agent est parti ou remis : sa demande, si elle est encore « à vérifier », devient
 * « envoyée ». Une erreur remonte : le fournisseur rejoue l'évènement.
 */
export async function confirmInformationAgentSend(
  event: ResendWebhookEvent,
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  if (event.type !== "email.sent" && event.type !== "email.delivered") return;
  const caseId = taggedInformationAgentCase(event.data.tags);
  const { from, to, email_id: emailId } = event.data;
  const sender = informationAgentSenderAddress(env);
  if (!caseId || !sender || normalizeEmail(from) !== sender || to.length !== 1) return;
  // Date du message et date de l'évènement ; l'une vaut pour l'autre si elle manque.
  const readable = (...dates: string[]) => dates.find((date) => Number.isFinite(Date.parse(date)));
  const sentAt = readable(event.data.created_at, event.created_at);
  const eventAt = readable(event.created_at, event.data.created_at);
  if (!emailId || !sentAt || !eventAt) return;
  const { error } = await supabaseAdmin.rpc("confirm_information_agent_send", {
    p_case_id: caseId,
    p_recipient_email: normalizeEmail(to[0]),
    p_provider_message_id: emailId,
    p_sent_at: new Date(sentAt).toISOString(),
    p_event_type: event.type,
    p_event_at: new Date(eventAt).toISOString(),
  });
  if (error) throw error;
}
