import { useState, type RefObject } from "react";
import CreditCard from "lucide-react/dist/esm/icons/credit-card.js";
import Link from "next/link";
import { toast } from "@/lib/toast";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { BillingOfferState } from "@/hooks/use-billing-offer";
import { ANALYSIS_RECURRING_LABEL, ANALYSIS_TRIAL_LABEL } from "@/lib/analysis-offer";
import { startAnalyseCheckout } from "@/lib/client-billing";
import { formatDate } from "@/lib/format/dates";
import { LEGAL_DOCUMENTS, publicLegalPublisher } from "@/lib/legal-documents";
import { WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";
import { trackProductEvent } from "@/lib/product-events";
import {
  ANALYSIS_MONTHLY_PRICE_TEXT,
  subscriptionSchedule,
  type SubscriptionSchedule,
} from "@/lib/subscription-schedule";
import { userMessage } from "@/lib/user-messages";

/**
 * Le récapitulatif avant le paiement de l'abonnement : montant du jour, échéancier, deux accords,
 * puis l'ouverture de Stripe. `BillingActions` le monte à neuf à chaque ouverture.
 */
export function CheckoutReviewDialog({
  open,
  onClose,
  returnFocusTo,
  offer,
  offerOpen,
  offerLabel,
  trialAvailable,
  reloadOffer,
  saleReturnPath,
}: {
  open: boolean;
  onClose: () => void;
  /** Le bouton qui a ouvert le récapitulatif : il reprend le focus à la fermeture. */
  returnFocusTo: RefObject<HTMLButtonElement | null>;
  offer: BillingOfferState;
  offerOpen: boolean;
  offerLabel: string;
  trialAvailable: boolean;
  reloadOffer: () => void;
  /** Fiche de vente à retrouver au retour du paiement. */
  saleReturnPath: string | undefined;
}) {
  const [busy, setBusy] = useState(false);
  /** Moment où le récapitulatif s'est ouvert : ses dates en partent. */
  const [reviewedAt, setReviewedAt] = useState(() => new Date());
  /**
   * Paiement refusé parce que le montant annoncé n'est pas celui qui serait payé : l'offre alors
   * affichée, relue aussitôt, et le message du serveur.
   */
  const [refusal, setRefusal] = useState<{ offer: BillingOfferState; message: string } | null>(
    null,
  );
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [immediatePerformanceAccepted, setImmediatePerformanceAccepted] = useState(false);

  const firstMonthDeductionCents = offer.status === "ready" ? offer.firstMonthDeductionCents : null;
  const refusalNotice = amountRefusalNotice(refusal, offer);
  const contactEmail = publicLegalPublisher().contactEmail;
  const schedule = subscriptionSchedule(reviewedAt, firstMonthDeductionCents);

  function startReview() {
    setReviewedAt(new Date());
    setTermsAccepted(false);
    setImmediatePerformanceAccepted(false);
  }

  const canOrder =
    termsAccepted && immediatePerformanceAccepted && !busy && offerOpen && !refusalNotice?.blocking;

  async function confirmCheckout() {
    if (!canOrder) return;
    // Récapitulatif resté ouvert au-delà de minuit : ses dates ne sont plus celles du paiement.
    if (formatDate(new Date().toISOString()) !== schedule.today) {
      startReview();
      toast.error("La date du paiement a changé. Vérifiez le récapitulatif, puis confirmez.");
      return;
    }
    setBusy(true);
    setRefusal(null);
    try {
      const response = await startAnalyseCheckout({
        consent: {
          termsAccepted: true,
          termsVersion: LEGAL_DOCUMENTS.terms.version,
          privacyVersion: LEGAL_DOCUMENTS.privacy.version,
          paymentObligationAcknowledged: true,
          immediatePerformanceRequested: true,
          withdrawalInformationAcknowledged: true,
        },
        announcedDeductionCents: trialAvailable ? null : firstMonthDeductionCents,
        returnTo: saleReturnPath,
      });
      trackProductEvent("checkout_started", { product: "subscription" });
      window.location.assign(response.url);
    } catch (error) {
      const message = userMessage(error, "Paiement indisponible");
      setBusy(false);
      if ((error as { code?: unknown } | null)?.code !== "FIRST_MONTH_AMOUNT_CHANGED") {
        toast.error(message);
        return;
      }
      // Le récapitulatif relit le montant, et les deux accords sont redonnés sur le nouveau.
      startReview();
      setRefusal({ offer, message });
      reloadOffer();
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        className="max-h-[92vh] overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocusTo.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Récapitulatif avant paiement</DialogTitle>
          <DialogDescription>
            Vérifiez l’offre et confirmez vos choix avant d’ouvrir le paiement sécurisé Stripe.
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border border-border bg-muted/35 p-4 text-sm">
          <div className="flex items-center justify-between gap-4">
            <div>
              <strong className="text-foreground">Immojudis Analyse</strong>
              <p className="mt-1 text-xs text-muted-foreground">
                {trialAvailable
                  ? ANALYSIS_TRIAL_LABEL
                  : "Abonnement mensuel, sans engagement de durée"}
              </p>
            </div>
            <strong className="text-lg text-foreground">{offerLabel}</strong>
          </div>
          {trialAvailable ? (
            <p className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
              Carte bancaire requise pendant l’essai. {ANALYSIS_RECURRING_LABEL}. Premier
              prélèvement à la fin de l’essai, puis chaque mois à la même date. Résiliable à tout
              moment depuis Mon compte : la résiliation empêche le prélèvement suivant et prend
              effet à la fin de la période mensuelle en cours. Stripe affiche le montant et la
              périodicité avant confirmation.
            </p>
          ) : (
            <>
              <CheckoutSchedule schedule={schedule} />
              <p className="mt-3 text-xs text-muted-foreground">
                Carte bancaire requise. Résiliable à tout moment : la résiliation empêche le
                prélèvement suivant. Stripe affiche le montant et la périodicité avant confirmation.
              </p>
            </>
          )}
          <p data-testid="checkout-withdrawal" className="mt-2 text-xs text-muted-foreground">
            Droit de rétractation : 14 jours à compter de la souscription. Pour l’exercer, utilisez
            le lien « {WITHDRAWAL_PAGE_LINK.label} », en bas de chaque page du site et dans Mon
            compte, après connexion.{" "}
            {contactEmail
              ? `Vous pouvez aussi écrire à ${contactEmail}.`
              : "Vous pouvez aussi nous écrire depuis la page Contact."}
          </p>
        </div>

        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 text-sm leading-relaxed">
          <input
            type="checkbox"
            checked={termsAccepted}
            onChange={(event) => setTermsAccepted(event.target.checked)}
            className="mt-1 h-4 w-4"
          />
          <span>
            J’accepte les{" "}
            <Link
              href="/conditions-generales"
              target="_blank"
              className="font-semibold text-gold-text underline"
            >
              conditions générales
            </Link>{" "}
            (version {LEGAL_DOCUMENTS.terms.version}) et je reconnais que la commande m’oblige à
            payer {trialAvailable ? "après l’essai " : ""}
            {offerLabel}, abonnement prélevé automatiquement chaque mois jusqu’à sa résiliation.
          </span>
        </label>

        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 text-sm leading-relaxed">
          <input
            type="checkbox"
            checked={immediatePerformanceAccepted}
            onChange={(event) => setImmediatePerformanceAccepted(event.target.checked)}
            className="mt-1 h-4 w-4"
          />
          <span>
            Je demande l’exécution immédiate avant la fin du délai de rétractation et reconnais
            avoir reçu l’information sur mon droit de 14 jours et sur le montant proportionnel
            éventuellement dû pour le service déjà fourni. La{" "}
            <Link
              href="/privacy"
              target="_blank"
              className="font-semibold text-gold-text underline"
            >
              politique de confidentialité
            </Link>{" "}
            est accessible avant la commande.
          </span>
        </label>

        {refusalNotice ? (
          <p
            role="alert"
            className="rounded-lg border border-border bg-warning-tint p-3 text-sm leading-relaxed text-foreground"
          >
            {refusalNotice.text}
          </p>
        ) : null}

        <DialogFooter>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="ij-login-button inline-flex items-center justify-center px-4 py-2 text-sm font-semibold disabled:opacity-60"
          >
            Annuler
          </button>
          <button
            type="button"
            onClick={confirmCheckout}
            disabled={!canOrder}
            className="ij-signup-button inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50"
          >
            <CreditCard className="h-4 w-4" />
            {busy ? "Redirection…" : "Commander avec obligation de paiement"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Ce que le récapitulatif dit d'un refus « montant changé », une fois l'offre relue : le nouveau
 * montant est à vérifier, ou le même revient, et recommander serait refusé de la même façon (une
 * réservation abandonnée n'a pas pu être rendue ; elle expire en 31 minutes).
 */
function amountRefusalNotice(
  refusal: { offer: BillingOfferState; message: string } | null,
  offer: BillingOfferState,
): { text: string; blocking: boolean } | null {
  if (!refusal || offer === refusal.offer) return null;
  if (offer.status !== "ready" || refusal.offer.status !== "ready") return null;
  return offer.firstMonthDeductionCents === refusal.offer.firstMonthDeductionCents
    ? {
        text: "Le montant ne peut pas être confirmé pour le moment. Réessayez dans 30 minutes. Rien n’a été prélevé.",
        blocking: true,
      }
    : { text: refusal.message, blocking: false };
}

/** Ce qui est payé aujourd'hui, ce qui le sera ensuite, et comment arrêter. */
function CheckoutSchedule({ schedule }: { schedule: SubscriptionSchedule }) {
  return (
    <ul
      data-testid="checkout-schedule"
      className="mt-3 space-y-2 border-t border-border pt-3 text-sm leading-relaxed text-foreground"
    >
      <li>
        {schedule.todayAmount ? (
          <>
            <strong>
              Aujourd’hui, {schedule.today} : {schedule.todayAmount}
            </strong>
            {schedule.deduction ? ` (${schedule.deduction})` : null}
          </>
        ) : (
          <>
            <strong>Aujourd’hui, {schedule.today} : premier mois.</strong> Vos achats à l’unité
            récents peuvent en être déduits : Stripe affiche le montant exact avant confirmation.
          </>
        )}
      </li>
      <li>
        <strong>
          Le {schedule.next}, puis chaque mois : {ANALYSIS_MONTHLY_PRICE_TEXT}
        </strong>
        , jusqu’à résiliation
      </li>
      <li>
        <strong>Pour arrêter :</strong> Mon compte, « Résilier mon abonnement ». Vous gardez l’accès
        jusqu’à la fin de la période mensuelle en cours.
      </li>
    </ul>
  );
}
