import "server-only";
import type Stripe from "stripe";
import {
  type SaleUnlockConfirmationOutcome,
  sendCommercialConfirmation,
} from "@/lib/commercial-acceptance";

/**
 * Confirmation d'une commande payée (abonnement ou achat à l'unité), à appeler une fois l'accès accordé :
 * un échec tracé ne fait pas rejouer l'événement, la relance quotidienne le reprend. Sans trace, ou quand
 * l'email est peut-être parti, l'erreur le fait renvoyer par Stripe : lui seul repasse assez tôt pour que
 * Resend reconnaisse l'envoi au lieu de le doubler. Ce qui précède l'appel doit donc être rejouable.
 */
export async function confirmOrder(
  session: Pick<Stripe.Checkout.Session, "id" | "metadata">,
  userId: string,
  paidAt: number,
  saleUnlockOutcome?: SaleUnlockConfirmationOutcome,
): Promise<void> {
  const acceptanceId = session.metadata?.commercial_acceptance_id;
  if (!acceptanceId) return;
  const outcome = await sendCommercialConfirmation({
    acceptanceId,
    checkoutSessionId: session.id,
    userId,
    paidAt: new Date(paidAt * 1000).toISOString(),
    saleUnlockOutcome,
  });
  if (outcome === "unverified") {
    throw new Error("Confirmation de commande : issue de l'envoi inconnue, à relancer.");
  }
}
