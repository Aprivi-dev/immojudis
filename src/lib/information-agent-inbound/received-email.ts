import "server-only";
import type { EmailReceivedEvent, Resend } from "resend";
import { z } from "zod";
import { enforceGlobalRateLimit } from "@/lib/rate-limit";
import { stringArray } from "@/lib/information-agent-inbound/text";
import { optionalText } from "@/lib/information-agent-inbound/types";

export type ReceivedInboundEmail = NonNullable<
  Awaited<ReturnType<Resend["emails"]["receiving"]["get"]>>["data"]
>;

/**
 * Provider fields the Resend SDK types do not (reliably) expose. Every field is
 * read leniently: a missing or malformed value degrades to an empty one exactly
 * as the previous ad-hoc casts did, and never rejects the whole delivery.
 */
const receivedEmailExtrasSchema = z.object({
  to: z
    .unknown()
    .optional()
    .transform((value) => stringArray(value)),
  received_for: z
    .unknown()
    .optional()
    .transform((value) => stringArray(value)),
  authentication: z.unknown().optional(),
  message_id: optionalText,
  /** En-têtes du message reçu (`Auto-Submitted`, `X-Autoreply`…), pour repérer les réponses automatiques. */
  headers: z.unknown().optional(),
});

type ReceivedEmailExtras = z.infer<typeof receivedEmailExtrasSchema>;

export function parseReceivedEmailExtras(received: unknown): ReceivedEmailExtras {
  const parsed = receivedEmailExtrasSchema.safeParse(received);
  return parsed.success
    ? parsed.data
    : { to: [], received_for: [], authentication: undefined, message_id: null, headers: undefined };
}

/** Message introuvable chez le fournisseur, qui ne le garde qu'un temps : inutile de réessayer. */
const GONE_STATUSES: readonly unknown[] = [404, 410, 422];

export class InboundEmailReadError extends Error {
  readonly gone: boolean;

  constructor(cause: unknown) {
    super("Inbound email read failed", { cause });
    this.name = "InboundEmailReadError";
    const { statusCode, name } = (cause ?? {}) as { statusCode?: unknown; name?: unknown };
    this.gone = GONE_STATUSES.includes(statusCode) || name === "not_found";
  }
}

/** Lit le message chez le fournisseur. Un échec remonte : le fournisseur (ou la file) rejoue la livraison. */
export async function readInboundEmail(
  resend: Resend,
  providerEmailId: string,
): Promise<ReceivedInboundEmail> {
  const { data, error } = await resend.emails.receiving.get(providerEmailId, {
    html_format: "cid",
  });
  if (error || !data) throw new InboundEmailReadError(error);
  return data;
}

/**
 * Plafond des lectures Resend pour des emails sans jeton de dossier ouvert : un envoi massif vers le domaine de
 * réponse (spam) ne doit pas épuiser le quota de l'API (429) qui sert aux vraies réponses. Au-delà,
 * la livraison échoue en 500 et le fournisseur la rejoue plus tard.
 */
const UNROUTED_FETCH_LIMIT = { limit: 30, windowSeconds: 60 } as const;

export async function readUnroutedInboundEmail(
  resend: Resend,
  providerEmailId: string,
): Promise<ReceivedInboundEmail> {
  await enforceGlobalRateLimit({
    bucketKey: "information-agent.unrouted-inbound-fetch",
    ...UNROUTED_FETCH_LIMIT,
  });
  return readInboundEmail(resend, providerEmailId);
}

/** Évènement de réception reconstitué pour rejouer un message déjà reçu (file d'attente, reprise). */
export function replayedInboundEvent({
  providerEmailId,
  receivedAt,
  from,
  to,
}: {
  providerEmailId: string;
  receivedAt: string;
  from: string;
  to: string[];
}): EmailReceivedEvent {
  return {
    type: "email.received",
    created_at: receivedAt,
    data: {
      email_id: providerEmailId,
      created_at: receivedAt,
      from,
      to,
      bcc: [],
      cc: [],
      received_for: to,
      message_id: providerEmailId,
      subject: "",
      attachments: [],
    },
  };
}
