import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { ResendEmailMessage } from "@/lib/email-alerts";
import { sendTrackedEmail } from "@/lib/send-tracked-email";
import { requireInformationAgentPortalSecret } from "@/lib/information-agent-signed-link";
import {
  informationAgentCanaryOnly,
  informationAgentOutboundEnabled,
  resolveInformationAgentEmailConfig,
} from "@/lib/information-agent/config";
import {
  autopilotSuspension,
  type AutopilotSettings,
} from "@/lib/information-agent/autopilot-rules";
import type { RoundtripProbeOutlook } from "@/lib/information-agent/roundtrip-probe-outlook";
import { roundtripProbeAddress } from "@/lib/information-agent/roundtrip-probe-token";

/**
 * Sonde d'aller-retour : un message envoyé par l'expéditeur et le fournisseur des demandes de l'agent, à une adresse
 * de NOTRE domaine de réception. Elle ne devient une preuve que si le webhook la reçoit
 * (`information-agent-inbound/roundtrip-probe-receipt.ts`). L'adresse est construite ici : aucun appelant ne choisit
 * le destinataire. Journalisée en mode `internal`, elle ne compte ni dans les plafonds ni dans les indicateurs.
 */
export type RoundtripProbeOutcome =
  | "sent"
  /** Envoi de l'agent fermé, ou canari : la sonde suit les mêmes interrupteurs que les demandes. */
  | "outbound_closed"
  /** Une sonde est déjà partie dans les 24 dernières heures (règle tenue par la base). */
  | "already_claimed";

export function buildRoundtripProbeMessage(from: string, to: string): ResendEmailMessage {
  const text =
    "Contrôle automatique : ce message vérifie que les réponses adressées à Immojudis sont bien reçues. Il n’appelle aucune réponse.";
  return {
    from,
    to,
    replyTo: null,
    subject: "Contrôle automatique de la réception",
    html: `<!doctype html><html lang="fr"><body><p>${text}</p></body></html>`,
    text,
  };
}

function roundtripProbeOutboundOpen(env: Readonly<Record<string, string | undefined>>): boolean {
  return informationAgentOutboundEnabled(env) && !informationAgentCanaryOnly(env);
}

/**
 * Où en est la sonde, pour l'écran. RÈGLE LIÉE : `failed` suit l'alerte `information_agent.roundtrip.missing`
 * (`public.evaluate_information_agent_followup_health`) : dernière sonde échue, de moins de 7 jours, sans preuve
 * depuis son envoi.
 */
export async function loadRoundtripProbeOutlook({
  settings,
  provenAt,
  env,
  now,
}: {
  settings: AutopilotSettings;
  provenAt: string | null;
  env: Readonly<Record<string, string | undefined>>;
  now: Date;
}): Promise<RoundtripProbeOutlook> {
  if (autopilotSuspension(settings, now) || !roundtripProbeOutboundOpen(env)) return "not_sending";
  const { data, error } = await supabaseAdmin
    .from("information_agent_roundtrip_probes")
    .select("sent_at")
    .lt("expires_at", now.toISOString())
    .gt("sent_at", new Date(now.getTime() - 7 * 86_400_000).toISOString())
    .order("sent_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  const lastSentAt = data?.[0]?.sent_at;
  const missing = lastSentAt && !(Date.parse(provenAt ?? "") >= Date.parse(lastSentAt));
  return missing ? "failed" : "scheduled";
}

export async function sendRoundtripProbe({
  env,
  now,
  fetchImpl,
}: {
  env: Readonly<Record<string, string | undefined>>;
  now: Date;
  fetchImpl: typeof fetch;
}): Promise<RoundtripProbeOutcome> {
  if (!roundtripProbeOutboundOpen(env)) return "outbound_closed";
  // Lus avant la réservation : une configuration incomplète ne consomme pas la sonde du jour.
  const { apiKey, from, inboundDomain } = resolveInformationAgentEmailConfig(
    env as NodeJS.ProcessEnv,
  );
  const secret = requireInformationAgentPortalSecret(env);
  const { data, error } = await supabaseAdmin.rpc("claim_information_agent_roundtrip_probe", {
    p_now: now.toISOString(),
  });
  if (error) throw error;
  const claimed = data?.[0];
  if (!claimed) return "already_claimed";
  const to = roundtripProbeAddress(
    { probeId: claimed.probe_id, expiresAt: new Date(claimed.expires_at) },
    inboundDomain,
    secret,
  );
  try {
    await sendTrackedEmail({
      apiKey,
      message: buildRoundtripProbeMessage(from, to),
      idempotencyKey: `information-agent-roundtrip-probe-${claimed.probe_id}`,
      fetchImpl,
      category: "agent",
      templateKey: "agent_roundtrip_probe",
      mode: "internal",
    });
  } catch (sendError) {
    const { error: refusalError } = await supabaseAdmin.rpc(
      "refuse_information_agent_roundtrip_probe",
      { p_probe_id: claimed.probe_id, p_refusal_code: "send_failed" },
    );
    // L'erreur d'envoi reste la principale ; sans cette trace, l'alerte dirait « rien reçu ».
    if (refusalError) {
      console.error(
        JSON.stringify({
          scope: "information_agent.autopilot",
          level: "error",
          code: "roundtrip_probe_refusal_error",
          error: refusalError.code ?? null,
        }),
      );
    }
    throw sendError;
  }
  return "sent";
}
