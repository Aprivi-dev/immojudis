import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { runAfterResponse } from "@/lib/after-response.server";
import { errorCode } from "@/lib/log-error-code";

/**
 * Motifs d'un appel refusé (400) par le webhook Stripe : la liste fermée de la contrainte de
 * `app_private.stripe_webhook_rejections` (migration 20261230100000), à laquelle un test la
 * compare.
 */
export const STRIPE_WEBHOOK_REJECTION_REASONS = [
  "signature_missing",
  "signature_invalid",
  "mode_mismatch",
] as const;

export type StripeWebhookRejectionReason = (typeof STRIPE_WEBHOOK_REJECTION_REASONS)[number];

/**
 * `signature_missing` n'ouvre jamais l'alerte et n'importe quel robot en produit : au plus une
 * écriture par minute et par instance, pour qu'un afflux d'appels anonymes ne devienne pas un
 * afflux d'écritures. Les deux autres motifs sont écrits à chaque refus : le seuil de l'alerte les
 * compte.
 */
const MISSING_SIGNATURE_WRITE_INTERVAL_MS = 60_000;
let lastMissingSignatureWriteAt: number | null = null;

function sampledOut(reason: StripeWebhookRejectionReason): boolean {
  if (reason !== "signature_missing") return false;
  const now = Date.now();
  if (
    lastMissingSignatureWriteAt !== null &&
    now - lastMissingSignatureWriteAt < MISSING_SIGNATURE_WRITE_INTERVAL_MS
  ) {
    return true;
  }
  lastMissingSignatureWriteAt = now;
  return false;
}

/**
 * Compte un refus dans sa tranche horaire, que lit l'alerte `stripe.webhook.rejected`
 * (`evaluate_stripe_webhook_signals`). Rien de la requête : le motif seul.
 *
 * L'écriture part une fois la réponse 400 envoyée et ne la change jamais. Une écriture refusée,
 * ou qui lève, va au journal (code de l'erreur seulement, jamais son détail) et s'arrête là :
 * l'alerte perd un refus, Stripe reçoit sa réponse.
 */
export function recordStripeWebhookRejection(reason: StripeWebhookRejectionReason): void {
  if (sampledOut(reason)) return;
  runAfterResponse(async () => {
    let failure: { reason: "rpc_error" | "exception"; error: unknown };
    try {
      const { error } = await supabaseAdmin.rpc("record_stripe_webhook_rejection", {
        p_reason: reason,
      });
      if (!error) return;
      failure = { reason: "rpc_error", error };
    } catch (error) {
      failure = { reason: "exception", error };
    }
    console.warn(
      JSON.stringify({
        scope: "stripe-webhook",
        event: "rejection_record_failed",
        rejection: reason,
        failure: failure.reason,
        code: errorCode(failure.error),
      }),
    );
  });
}
