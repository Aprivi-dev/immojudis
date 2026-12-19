import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { runAfterResponse } from "@/lib/after-response.server";

/**
 * Motif d'un appel refusé (400) par le webhook Stripe. Liste fermée de
 * `public.record_stripe_webhook_rejection` et de la contrainte de `app_private.stripe_webhook_rejections`
 * (migration 20261230100000) : les trois vont ensemble.
 */
export type StripeWebhookRejectionReason =
  | "signature_missing"
  | "signature_invalid"
  | "mode_mismatch";

/**
 * Compte un refus dans sa tranche horaire, que lit l'alerte `stripe.webhook.rejected`
 * (`evaluate_stripe_webhook_signals`). Rien de la requête : le motif seul.
 *
 * L'écriture part une fois la réponse 400 envoyée et ne la change jamais. Une écriture refusée, ou qui
 * lève, va au journal (code de la base seulement, jamais son détail) et s'arrête là : l'alerte perd un
 * refus, Stripe reçoit sa réponse.
 */
export function recordStripeWebhookRejection(reason: StripeWebhookRejectionReason): void {
  runAfterResponse(async () => {
    let failure: { reason: "rpc_error" | "exception"; code: string | null };
    try {
      const { error } = await supabaseAdmin.rpc("record_stripe_webhook_rejection", {
        p_reason: reason,
      });
      if (!error) return;
      failure = { reason: "rpc_error", code: error.code || null };
    } catch {
      failure = { reason: "exception", code: null };
    }
    console.warn(
      JSON.stringify({
        scope: "stripe-webhook",
        event: "rejection_record_failed",
        rejection: reason,
        failure: failure.reason,
        code: failure.code,
      }),
    );
  });
}
