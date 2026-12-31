"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/primitives";
import { OfferOpeningRequest } from "@/components/OfferOpeningRequestLazy";
import { SaleSheetSummary } from "@/components/sale-detail/SaleSheetSummary";
import type { SaleUnlockPurchaseOfferState } from "@/hooks/use-sale-unlock-purchase-offer";
import { rememberCreditsBeforePurchase } from "@/components/sale-detail/use-sale-unlock-purchase-return";
import { startSaleUnlockCheckout } from "@/lib/client-sale-unlock-checkout";
import { saleUnlockCheckoutRefusalCode } from "@/lib/sale-unlock-checkout-contract";
import { LEGAL_DOCUMENTS } from "@/lib/legal-documents";
import { offersPathFromSale } from "@/lib/navigation";
import { nonBreakingUnits } from "@/lib/non-breaking-units";
import {
  SALE_PURCHASE_CONSENT_MISSING_TEXT,
  SALE_PURCHASE_CREDIT_REMINDER,
  SALE_PURCHASE_IMMEDIATE_ACCESS_TEXT,
  SALE_UNLOCK_CHECKOUT_CONFLICT_TEXTS,
  saleUnlockPurchaseChoiceTexts,
} from "@/lib/sale-unlock-purchase-texts";
import type { SaleSheetContents } from "@/lib/sale-sheet-contents";
import { SALE_PURCHASE_WITHDRAWAL_TEXT } from "@/lib/withdrawal-mentions";
import { trackProductEvent } from "@/lib/product-events";
import { userMessage } from "@/lib/user-messages";

type ReadyOffer = Extract<SaleUnlockPurchaseOfferState, { status: "ready" }> & {
  purchase: NonNullable<Extract<SaleUnlockPurchaseOfferState, { status: "ready" }>["purchase"]>;
};

/**
 * L'achat de cette vente quand le déblocage du compte gratuit a servi et que l'achat à l'unité est
 * ouvert : son prix (et celui de l'abonnement quand il se souscrit) en une phrase, le bouton
 * principal « Ouvrir cette vente pour {prix} », puis le lien vers l'offre Analyse. Le bouton n'ouvre
 * que le récapitulatif « Avant le paiement » : deux cases non cochées, obligatoires (conditions
 * générales ; accès immédiat et perte du droit de rétractation), sur le modèle du récapitulatif de
 * l'abonnement (`BillingActions`) ; seul « Commander avec obligation de paiement » mène au paiement.
 * Pas de compte à rebours, pas de rareté : les montants viennent de l'offre lue.
 */
export function SaleUnlockPurchaseChoices({
  saleId,
  credits,
  offer,
  items,
  contents,
  onConflict,
  onAnnounce,
}: {
  saleId: string;
  /** Crédits du compte avant le paiement : au retour, un crédit de plus dit que l'achat en est devenu un. */
  credits: number;
  offer: ReadyOffer;
  /** Ce que l'ouverture donne sur cette vente (`unlockedItemsText`). */
  items: string;
  /** Ce que contient la fiche, dit au-dessus du bouton puis dans le récapitulatif ; `null` : inconnu. */
  contents: SaleSheetContents | null;
  /** Le serveur a refusé l'achat (409) : le message à montrer ; la fiche relit la situation. */
  onConflict: (text: string) => void;
  /** Texte à annoncer aux lecteurs d'écran (région `aria-live` de la carte). */
  onAnnounce: (text: string) => void;
}) {
  const { analysisOpen, analysisLabel, analysisCents, purchase, firstMonthDeductionCents } = offer;
  const texts = saleUnlockPurchaseChoiceTexts({
    unit: purchase,
    subscriptionLabel: analysisOpen ? analysisLabel : null,
    subscriptionCents: analysisCents,
    firstMonthDeductionCents,
  });
  const [step, setStep] = useState<"idle" | "consent" | "pending">("idle");
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [accessAccepted, setAccessAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstBoxRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const ids = useId();
  const consentTitleId = `${ids}-consentement`;
  const missingId = `${ids}-manque`;
  const consentGiven = termsAccepted && accessAccepted;

  // The button that opened the consent disappears: the focus moves to the first box, and back.
  useEffect(() => {
    if (step === "consent") firstBoxRef.current?.focus();
    if (step === "idle" && returnFocus.current) {
      returnFocus.current = false;
      triggerRef.current?.focus();
    }
  }, [step]);

  // Les prix sont à l'écran : une mesure par affichage.
  useEffect(() => {
    trackProductEvent("prices_viewed", { spent: true });
  }, []);

  function openConsent() {
    trackProductEvent("buy_clicked", { product: "unit" });
    setTermsAccepted(false);
    setAccessAccepted(false);
    setError(null);
    setStep("consent");
  }

  function cancel() {
    returnFocus.current = true;
    setStep("idle");
  }

  async function pay() {
    if (!consentGiven || step === "pending") return;
    setStep("pending");
    setError(null);
    onAnnounce("Ouverture du paiement…");
    try {
      const { url } = await startSaleUnlockCheckout({
        saleId,
        consent: {
          termsAccepted: true,
          termsVersion: LEGAL_DOCUMENTS.terms.version,
          privacyVersion: LEGAL_DOCUMENTS.privacy.version,
          // Première case : conditions générales et obligation de payer.
          paymentObligationAcknowledged: true,
          // Seconde case : accès immédiat et perte du droit de rétractation une fois l'accès fourni.
          immediatePerformanceRequested: true,
          withdrawalInformationAcknowledged: true,
          withdrawalWaiverAcknowledged: true,
        },
      });
      rememberCreditsBeforePurchase(saleId, credits);
      // Comme pour l'abonnement : mesuré seulement quand la page de paiement est obtenue.
      trackProductEvent("checkout_started", { product: "unit" });
      window.location.assign(url);
    } catch (failure) {
      const code = saleUnlockCheckoutRefusalCode(failure);
      if (code) {
        setStep("idle");
        onConflict(SALE_UNLOCK_CHECKOUT_CONFLICT_TEXTS[code]);
        return;
      }
      setStep("consent");
      const message = userMessage(failure, "Le paiement n’a pas pu être ouvert. Réessayez.");
      setError(message);
      onAnnounce("");
    }
  }

  return (
    <div className="mt-2">
      <p data-testid="sale-purchase-offer" className="leading-relaxed">
        {nonBreakingUnits(texts.offer)}
      </p>
      {contents && step === "idle" ? <SaleSheetSummary contents={contents} items={items} /> : null}
      {step === "idle" ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
          <Button ref={triggerRef} variant="primary" onClick={openConsent}>
            {texts.saleCallToAction}
          </Button>
          {analysisOpen ? (
            <Link
              href={offersPathFromSale(saleId, "#tarifs")}
              onClick={() => trackProductEvent("buy_clicked", { product: "subscription" })}
              className="inline-flex min-h-11 items-center font-semibold text-gold-text underline underline-offset-4"
            >
              Voir l’offre Analyse
            </Link>
          ) : null}
        </div>
      ) : (
        <div
          role="group"
          aria-labelledby={consentTitleId}
          className="mt-6 border-t border-rule pt-5"
        >
          <h3 id={consentTitleId} className="text-lg font-semibold">
            Avant le paiement
          </h3>
          <p className="mt-1 leading-relaxed">
            Déblocage de cette vente : {purchase.label}, paiement unique par carte sur la page
            sécurisée de Stripe, qui affiche le montant avant confirmation.
          </p>
          {contents ? <SaleSheetSummary contents={contents} items={items} heading="h4" /> : null}
          <label className="mt-3 flex min-h-11 cursor-pointer items-start gap-3 leading-relaxed">
            <input
              ref={firstBoxRef}
              type="checkbox"
              checked={termsAccepted}
              onChange={(event) => setTermsAccepted(event.target.checked)}
              disabled={step === "pending"}
              className="mt-1 size-4 shrink-0 accent-gold"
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
              payer {purchase.label}.
            </span>
          </label>
          <label className="mt-2 flex min-h-11 cursor-pointer items-start gap-3 leading-relaxed">
            <input
              type="checkbox"
              checked={accessAccepted}
              onChange={(event) => setAccessAccepted(event.target.checked)}
              disabled={step === "pending"}
              className="mt-1 size-4 shrink-0 accent-gold"
            />
            <span>{SALE_PURCHASE_IMMEDIATE_ACCESS_TEXT}</span>
          </label>
          <p className="mt-3 font-medium leading-relaxed">{SALE_PURCHASE_CREDIT_REMINDER}</p>
          <p className="mt-2 leading-relaxed">{SALE_PURCHASE_WITHDRAWAL_TEXT}</p>
          <p className="mt-2 text-note leading-relaxed text-ink-soft">
            L’achat est enregistré sur votre compte (vente, date, versions acceptées).{" "}
            <Link
              href="/privacy"
              target="_blank"
              className="font-semibold underline underline-offset-4"
            >
              Politique de confidentialité
            </Link>
          </p>
          <div className="mt-3 flex flex-wrap gap-3">
            <Button
              variant="primary"
              onClick={() => void pay()}
              disabled={!consentGiven || step === "pending"}
              aria-describedby={consentGiven ? undefined : missingId}
            >
              {step === "pending"
                ? "Ouverture du paiement…"
                : "Commander avec obligation de paiement"}
            </Button>
            <Button variant="secondary" onClick={cancel} disabled={step === "pending"}>
              Annuler
            </Button>
          </div>
          {consentGiven ? null : (
            <p id={missingId} className="mt-2 text-note leading-relaxed text-ink-soft">
              {SALE_PURCHASE_CONSENT_MISSING_TEXT}
            </p>
          )}
          {error ? (
            <p role="alert" className="mt-3 text-danger">
              {error}
            </p>
          ) : null}
        </div>
      )}
      {texts.saleDeduction ? (
        <p className="mt-3 leading-relaxed text-ink-soft">{texts.saleDeduction}</p>
      ) : null}
      {texts.subscriptionDeduction ? (
        <p className="mt-3 font-medium leading-relaxed">{texts.subscriptionDeduction}</p>
      ) : null}
      {analysisOpen ? null : (
        // L'abonnement ne se souscrit pas : il n'est pas proposé, la demande d'ouverture reste.
        <>
          <p className="mt-4 leading-relaxed text-ink-soft">
            L’offre Analyse n’est pas encore ouverte à la souscription.
          </p>
          <div className="mt-3 max-w-sm">
            <OfferOpeningRequest source="sale_page" className="mt-0" />
          </div>
        </>
      )}
    </div>
  );
}
