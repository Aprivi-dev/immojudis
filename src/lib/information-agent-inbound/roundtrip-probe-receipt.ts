import "server-only";
import type { EmailReceivedEvent, Resend } from "resend";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { informationAgentSenderAddress } from "@/lib/information-agent-inbound/delivery-events";
import {
  parseReceivedEmailExtras,
  readInboundEmail,
} from "@/lib/information-agent-inbound/received-email";
import {
  normalizeInboundSenderAuthentication,
  type InboundSenderAuthentication,
} from "@/lib/information-agent-inbound/sender-authentication";
import { normalizeEmail } from "@/lib/information-agent-inbound/text";
import type { InformationAgentInboundResult } from "@/lib/information-agent-inbound/types";
import {
  isRoundtripProbeAddress,
  type RoundtripProbeToken,
} from "@/lib/information-agent/roundtrip-probe-token";

type ProbeRefusal =
  | "expired"
  | "sender_mismatch"
  | "sender_not_authenticated"
  /** Le fournisseur ne rend aucun verdict : ce n'est pas un échec d'authentification, mais ce n'est pas une preuve. */
  | "sender_authentication_missing";
type ProbeVerdict = { refusal: ProbeRefusal | null; authentication?: InboundSenderAuthentication };

function logProbe(level: "info" | "warn", fields: Record<string, unknown>): void {
  console[level](
    JSON.stringify({
      scope: "information-agent-inbound",
      level,
      event: "roundtrip_probe",
      ...fields,
    }),
  );
}

function eventSender(event: EmailReceivedEvent): string {
  return normalizeEmail(typeof event.data.from === "string" ? event.data.from : "");
}

/**
 * Réception d'une sonde d'aller-retour, jeton déjà vérifié. Mêmes exigences que pour une réponse : avant l'échéance,
 * venue de l'expéditeur de l'agent, authentifiée par le fournisseur. Elle n'entre jamais dans le circuit des
 * réponses : ni dossier, ni message, ni message non rattaché. Une panne du fournisseur ou de la base remonte : le
 * fournisseur rejoue la livraison.
 */
export async function settleRoundtripProbe({
  probe,
  event,
  resend,
  env,
  now = new Date(),
}: {
  probe: RoundtripProbeToken;
  event: EmailReceivedEvent;
  resend: Resend;
  env: Readonly<Record<string, string | undefined>>;
  now?: Date;
}): Promise<InformationAgentInboundResult> {
  const { refusal, authentication } = await judgeProbe({ probe, event, resend, env, now });
  let outcome: string;
  if (refusal) {
    const { error } = await supabaseAdmin.rpc("refuse_information_agent_roundtrip_probe", {
      p_probe_id: probe.probeId,
      p_refusal_code: refusal,
    });
    if (error) throw error;
    outcome = refusal;
  } else {
    const { data: proven, error } = await supabaseAdmin.rpc(
      "prove_information_agent_roundtrip_probe",
      {
        p_probe_id: probe.probeId,
        p_provider_email_id: event.data.email_id,
        p_now: now.toISOString(),
      },
    );
    if (error) throw error;
    // Faux : preuve déjà inscrite (livraison rejouée), ou sonde purgée.
    outcome = proven ? "received" : "already_settled";
  }
  // Verdicts à valeurs fermées (`normalizeInboundSenderAuthentication`), jamais l'en-tête reçu.
  const { spf, dkim, dmarc } = authentication ?? {};
  logProbe(refusal ? "warn" : "info", { probeId: probe.probeId, outcome, spf, dkim, dmarc });
  return { accepted: true, ignored: true };
}

async function judgeProbe({
  probe,
  event,
  resend,
  env,
  now,
}: Required<Parameters<typeof settleRoundtripProbe>[0]>): Promise<ProbeVerdict> {
  if (now > probe.expiresAt) return { refusal: "expired" };
  const sender = eventSender(event);
  if (!sender || sender !== informationAgentSenderAddress(env)) {
    return { refusal: "sender_mismatch" };
  }
  const received = await readInboundEmail(resend, event.data.email_id);
  const authentication = normalizeInboundSenderAuthentication(
    parseReceivedEmailExtras(received).authentication,
  );
  if (authentication.status === "pass") return { refusal: null, authentication };
  const { spf, dkim, dmarc } = authentication;
  const noVerdict = [spf, dkim, dmarc].every((result) => result === "missing");
  return {
    refusal: noVerdict ? "sender_authentication_missing" : "sender_not_authenticated",
    authentication,
  };
}

/** Sonde de notre expéditeur dont la signature n'est pas reconnue (secret changé depuis l'envoi). */
export function isUnrecognizedRoundtripProbe(
  event: EmailReceivedEvent,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const sender = eventSender(event);
  return (
    Boolean(sender) &&
    sender === informationAgentSenderAddress(env) &&
    [...event.data.to, ...event.data.received_for].some(isRoundtripProbeAddress)
  );
}

/** Ni preuve, ni message à traiter : l'alerte de la sonde non revenue s'ouvre à son échéance. */
export function ignoreUnrecognizedRoundtripProbe(): InformationAgentInboundResult {
  logProbe("warn", { outcome: "unrecognized_signature" });
  return { accepted: true, ignored: true };
}
