import { handleStripeWebhook, StripeEventModeMismatchError } from "@/lib/billing";
import { PublicApiError } from "@/lib/api-errors";
import { apiError, apiJson, createApiRequestContext } from "@/lib/api-observability";
import { runBillingReconciliationJob } from "@/lib/billing-reconciliation";
import { recordStripeWebhookRejection } from "@/lib/billing-webhook-rejections";

// Un remboursement échoué relance tout le rapprochement : même durée que sa tâche planifiée.
export const maxDuration = 300;

// Refus en 400, chacun compté ici sans changer la réponse (alerte `stripe.webhook.rejected`) :
// signature absente, signature rejetée par la vérification de Stripe, événement d'un autre mode que
// la clé secrète (`StripeEventModeMismatchError`). Toute autre panne (base, Stripe, configuration)
// répond 5xx pour que Stripe rejoue l'événement.
function isSignatureError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { type?: unknown }).type === "StripeSignatureVerificationError"
  );
}

export async function POST(request: Request) {
  const context = createApiRequestContext(request, "api.stripe.webhook");
  try {
    const signature = request.headers.get("stripe-signature");
    if (!signature) {
      recordStripeWebhookRejection("signature_missing");
      throw new PublicApiError("Signature Stripe manquante.", 400);
    }

    const result = await handleStripeWebhook({
      payload: await request.text(),
      signature,
      reportFailedRefund: (failedRefundId) => runBillingReconciliationJob({ failedRefundId }),
    });

    return apiJson({ received: true, ...result }, context);
  } catch (error) {
    if (isSignatureError(error)) {
      recordStripeWebhookRejection("signature_invalid");
      return apiError(new PublicApiError("Signature Stripe invalide.", 400), context, {
        fallbackMessage: "Signature Stripe invalide.",
      });
    }
    if (error instanceof StripeEventModeMismatchError) {
      recordStripeWebhookRejection("mode_mismatch");
    }
    return apiError(error, context, {
      fallbackMessage: "Webhook Stripe indisponible.",
      fallbackStatus: 500,
    });
  }
}
