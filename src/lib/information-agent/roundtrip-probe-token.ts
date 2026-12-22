import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizeEmail } from "@/lib/information-agent-inbound/text";

/**
 * Adresse à usage unique d'une sonde d'aller-retour : `enquete+sonde-<numéro>.<échéance>.<signature>@<domaine de
 * réception>`. Le numéro est celui de la ligne `information_agent_roundtrip_probes` ; la signature est un HMAC du
 * numéro et de l'échéance avec le secret des liens de l'agent. L'usage unique est tenu par la base
 * (`prove_information_agent_roundtrip_probe`).
 */
const TOKEN_CONTEXT = "immojudis:information-agent:roundtrip-probe:v1";
/** 128 bits : la partie locale d'une adresse est limitée à 64 caractères. */
const SIGNATURE_HEX_CHARS = 32;
const LOCAL_PART = /^enquete\+sonde-([0-9a-z]{1,11})\.([0-9a-z]{1,9})\.([0-9a-f]{32})$/;

export type RoundtripProbeToken = { probeId: number; expiresAt: Date };

function signature(probeId: number, expiresAtSeconds: number, secret: string): string {
  return createHmac("sha256", secret)
    .update(`${TOKEN_CONTEXT}:${probeId}:${expiresAtSeconds}`)
    .digest("hex")
    .slice(0, SIGNATURE_HEX_CHARS);
}

function probeLocalPart(address: string): { match: RegExpExecArray; domain: string } | null {
  const email = normalizeEmail(address);
  const separator = email.lastIndexOf("@");
  const match = separator > 0 ? LOCAL_PART.exec(email.slice(0, separator)) : null;
  return match ? { match, domain: email.slice(separator + 1) } : null;
}

export function roundtripProbeAddress(
  { probeId, expiresAt }: RoundtripProbeToken,
  inboundDomain: string,
  secret: string,
): string {
  const seconds = Math.floor(expiresAt.getTime() / 1000);
  return `enquete+sonde-${probeId.toString(36)}.${seconds.toString(36)}.${signature(probeId, seconds, secret)}@${inboundDomain}`;
}

/** L'adresse a la forme d'une sonde, signée ou non : jamais celle d'un professionnel. */
export function isRoundtripProbeAddress(address: string): boolean {
  return probeLocalPart(address) !== null;
}

/** Sonde désignée par ces adresses, ou null. Une signature fausse ne désigne aucune sonde. */
export function findRoundtripProbe(
  addresses: readonly string[],
  inboundDomain: string,
  secret: string,
): RoundtripProbeToken | null {
  for (const address of addresses) {
    const parsed = probeLocalPart(address);
    if (!parsed || parsed.domain !== inboundDomain) continue;
    const [, id, expiry, received] = parsed.match;
    const probeId = Number.parseInt(id, 36);
    const seconds = Number.parseInt(expiry, 36);
    if (!Number.isSafeInteger(probeId)) continue;
    const expected = Buffer.from(signature(probeId, seconds, secret), "hex");
    if (timingSafeEqual(expected, Buffer.from(received, "hex"))) {
      return { probeId, expiresAt: new Date(seconds * 1000) };
    }
  }
  return null;
}
