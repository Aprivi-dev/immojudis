import { useEffect, useRef, useState } from "react";
import CreditCard from "lucide-react/dist/esm/icons/credit-card.js";
import CircleX from "lucide-react/dist/esm/icons/circle-x.js";
import Settings from "lucide-react/dist/esm/icons/settings.js";
import { toast } from "@/lib/toast";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAccessPlanQuery } from "@/hooks/use-access-plan";
import { useAuth } from "@/hooks/use-auth";
import {
  useBillingOffer,
  type BillingOfferSource,
  type BillingOfferState,
} from "@/hooks/use-billing-offer";
import { useLaunchOffer } from "@/hooks/use-launch-offer";
import { useCheckoutReturn, type CheckoutReturn } from "@/hooks/use-checkout-return";
import { useOffersSaleReturn } from "@/hooks/use-offers-sale-return";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatDate, formatShortDate } from "@/lib/format/dates";
import { launchOfferText } from "@/lib/launch-offer";
import { loginPathWithRedirect, WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";
import {
  openBillingPortal,
  openSubscriptionCancellation,
  startAnalyseCheckout,
} from "@/lib/client-billing";
import {
  hasLiveStripeSubscription,
  isCancellableSubscriptionStatus,
  pastDueGraceEnd,
  type PlanBilling,
} from "@/lib/plans";
import type { OfferOpeningConsentSource } from "@/lib/offer-opening-consent";
import { LEGAL_DOCUMENTS, publicLegalPublisher } from "@/lib/legal-documents";
import {
  ANALYSIS_RECURRING_LABEL,
  ANALYSIS_SUBSCRIPTION_ONLY_LABEL,
  ANALYSIS_TRIAL_LABEL,
  resolveAnalysisOfferLabel,
  STRIPE_CHECKOUT_TRIAL_OFFERED,
} from "@/lib/analysis-offer";
import { OfferOpeningRequest } from "@/components/OfferOpeningRequestLazy";
import {
  ANALYSIS_MONTHLY_PRICE_TEXT,
  subscriptionSchedule,
  type SubscriptionSchedule,
} from "@/lib/subscription-schedule";
import { userMessage } from "@/lib/user-messages";
import { trackProductEvent } from "@/lib/product-events";

/** After a Stripe payment the webhook may take a moment: re-read the plan every 2 s, 30 s at most. */
const ACTIVATION_POLL_INTERVAL_MS = 2_000;
const ACTIVATION_POLL_WINDOW_MS = 30_000;

type PlanReadState = "loading" | "ready" | "error";
type ActivationState = "idle" | "pending" | "active" | "timeout";

export function BillingActions({
  className = "",
  hideHelper = false,
  openingSource,
  offerSource,
  handleCheckoutReturn = false,
}: {
  className?: string;
  hideHelper?: boolean;
  /** Page that shows this block, kept with an « opening » request made from it. */
  openingSource: OfferOpeningConsentSource;
  /** Offer already read by the page; without it this component reads the offer itself. */
  offerSource?: BillingOfferSource;
  /** Show the Stripe return message and wait for the plan to switch to Analyse. */
  handleCheckoutReturn?: boolean;
}) {
  const { user, loading } = useAuth();
  const userId = user?.id ?? null;
  const router = useRouter();
  const ownOffer = useBillingOffer(!offerSource);
  const { offer, reload: reloadOffer } = offerSource ?? ownOffer;
  const checkoutReturn = useCheckoutReturn(handleCheckoutReturn);
  const saleReturnPath = useOffersSaleReturn();
  const launch = useLaunchOffer();
  const planQuery = useAccessPlanQuery(userId);
  const entitlements = userId ? planQuery.data?.plan : undefined;
  const plan = entitlements?.plan ?? null;
  // Plan Analyse pendant l'essai gratuit à l'inscription (pas d'abonnement) : aucun parcours de paiement.
  const launchOfferPlan = entitlements?.launchOffer === true;
  const currentPeriodEnd = entitlements?.currentPeriodEnd ?? null;
  const billing = entitlements?.billing ?? null;
  const planState: PlanReadState =
    !userId || entitlements ? "ready" : planQuery.isError ? "error" : "loading";
  const refetchPlan = planQuery.refetch;
  const [activation, setActivation] = useState<ActivationState>("idle");
  const [busy, setBusy] = useState<"checkout" | "portal" | "cancel" | null>(null);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  /** Moment où le récapitulatif s'est ouvert : ses dates en partent. */
  const [reviewedAt, setReviewedAt] = useState<Date | null>(null);
  /**
   * Paiement refusé parce que le montant annoncé n'est pas celui qui serait payé : l'offre alors
   * affichée, relue aussitôt, et le message du serveur.
   */
  const [refusal, setRefusal] = useState<{ offer: BillingOfferState; message: string } | null>(
    null,
  );
  const checkoutTriggerRef = useRef<HTMLButtonElement>(null);
  const bannerRef = useRef<HTMLParagraphElement>(null);
  const activationStartedAt = useRef<number | null>(null);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [immediatePerformanceAccepted, setImmediatePerformanceAccepted] = useState(false);

  const offerOpen = offer.status === "ready" && offer.open;
  const trialAvailable =
    offer.status === "ready" ? offer.trialAvailable : STRIPE_CHECKOUT_TRIAL_OFFERED;
  const firstMonthDeductionCents = offer.status === "ready" ? offer.firstMonthDeductionCents : null;
  const offerLabel = (offer.status === "ready" ? offer.label : null) ?? resolveAnalysisOfferLabel();
  const refusalNotice = amountRefusalNotice(refusal, offer);
  const contactEmail = publicLegalPublisher().contactEmail;
  const schedule = reviewedAt ? subscriptionSchedule(reviewedAt, firstMonthDeductionCents) : null;

  // Abonné (ou premium, administrateur) : le portail de paiement s'applique. Le surclassement de
  // l'offre de lancement n'est pas un abonnement : il n'ouvre ni portail ni résiliation.
  const hasAnalysis = plan === "analyse" && !launchOfferPlan;

  // Back from a successful Stripe payment: the subscription is activated by a webhook,
  // so the plan may still read "Découverte" (or the free trial) for a few seconds.
  useEffect(() => {
    if (checkoutReturn !== "success" || !userId || planState === "loading") return;
    if (hasAnalysis) {
      setActivation("active");
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    activationStartedAt.current ??= Date.now();
    setActivation("pending");

    const poll = async () => {
      const { data } = await refetchPlan();
      if (!active || (data?.plan.plan === "analyse" && !data.plan.launchOffer)) return;
      if (Date.now() - (activationStartedAt.current ?? Date.now()) >= ACTIVATION_POLL_WINDOW_MS) {
        setActivation("timeout");
        return;
      }
      timer = setTimeout(poll, ACTIVATION_POLL_INTERVAL_MS);
    };
    timer = setTimeout(poll, ACTIVATION_POLL_INTERVAL_MS);

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [checkoutReturn, userId, planState, hasAnalysis, refetchPlan]);

  // Only a real Stripe subscription sends to the portal.  A Stripe customer alone is not
  // enough: it exists as soon as the payment page opens, even if the visitor never paid.
  // A subscriber whose renewal failed has lost the plan but still needs the portal to
  // update the card: a new checkout would be refused for them.
  const managesBilling = hasAnalysis || hasLiveStripeSubscription(billing, currentPeriodEnd);
  // The server checks the subscription and its status again on the user's own row and supplies
  // the subscription id. That Stripe's cancellation flow accepts every status offered here
  // (`incomplete`, `unpaid` and `paused` at Stripe all read `paused`) is not verified.
  const canCancel =
    managesBilling &&
    Boolean(billing?.hasStripeSubscription) &&
    isCancellableSubscriptionStatus(billing?.status) &&
    Boolean(currentPeriodEnd) &&
    // Résiliation déjà enregistrée, et sûre : il n'y a plus rien à résilier.
    billing?.renewal?.kind !== "ends";
  const checkingAccount = loading || (Boolean(userId) && planState === "loading");

  function redirectToLogin() {
    const redirect =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/offres";
    router.push(loginPathWithRedirect(redirect, { reason: "offre" }));
  }

  async function openCheckoutReview() {
    if (loading || busy || !offerOpen) return;
    if (!user) {
      redirectToLogin();
      return;
    }

    startReview();
    setRefusal(null);
    setCheckoutOpen(true);
  }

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
    if (formatDate(new Date().toISOString()) !== schedule?.today) {
      startReview();
      toast.error("La date du paiement a changé. Vérifiez le récapitulatif, puis confirmez.");
      return;
    }
    setBusy("checkout");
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
      setBusy(null);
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

  async function openPortal() {
    if (loading || busy) return;
    if (!user) {
      redirectToLogin();
      return;
    }

    setBusy("portal");
    try {
      const response = await openBillingPortal();
      window.location.assign(response.url);
    } catch (error) {
      toast.error(userMessage(error, "Portail de paiement indisponible"));
      setBusy(null);
    }
  }

  async function openCancellation() {
    if (loading || busy) return;
    if (!user) {
      redirectToLogin();
      return;
    }

    setBusy("cancel");
    try {
      const response = await openSubscriptionCancellation();
      window.location.assign(response.url);
    } catch (error) {
      toast.error(userMessage(error, "Résiliation indisponible"));
      setBusy(null);
    }
  }

  const portalLabel =
    busy === "portal"
      ? "Ouverture..."
      : hasAnalysis
        ? "Gérer mon abonnement Analyse"
        : "Gérer mon abonnement";
  const purchaseLabel =
    busy === "checkout"
      ? "Redirection..."
      : trialAvailable
        ? "Démarrer l’essai Analyse"
        : `Souscrire à Analyse, ${ANALYSIS_MONTHLY_PRICE_TEXT} par mois`;
  const expiryLabel = formatAccessEnd(currentPeriodEnd, billing);
  const checkoutBanner = checkoutReturnBanner({
    checkoutReturn,
    signedIn: Boolean(userId),
    activation: hasAnalysis ? "active" : activation,
  });

  // Le retour du paiement ouvre le haut de /offres : le message, dans la carte Analyse, serait hors écran.
  const subscribedBannerShown = checkoutReturn === "success" && checkoutBanner !== null;
  useEffect(() => {
    if (subscribedBannerShown) bannerRef.current?.scrollIntoView?.({ block: "center" });
  }, [subscribedBannerShown]);

  return (
    <>
      {checkoutBanner ? (
        <p
          ref={bannerRef}
          role="status"
          className="mb-3 rounded-lg border border-border bg-muted/35 p-3 text-sm leading-relaxed text-brand-navy"
        >
          <strong>{checkoutBanner.title}</strong> {checkoutBanner.text}
          {checkoutBanner.activated ? (
            <>
              {" "}
              <Link
                href={saleReturnPath ?? "/sales"}
                className="font-semibold text-gold-text underline underline-offset-4"
              >
                {saleReturnPath ? "Revenir à la vente que vous consultiez" : "Voir les ventes"}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}

      {managesBilling ? (
        <div className={`flex flex-col gap-2 sm:flex-row ${className}`}>
          <button
            type="button"
            onClick={openPortal}
            ref={checkoutTriggerRef}
            disabled={loading || Boolean(busy)}
            className="ij-signup-button inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
          >
            <CreditCard className="h-4 w-4" />
            {portalLabel}
          </button>
          {hasAnalysis ? (
            <button
              type="button"
              onClick={openPortal}
              disabled={loading || Boolean(busy)}
              className="ij-login-button inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Settings className="h-4 w-4" />
              {busy === "portal" ? "Ouverture..." : (expiryLabel ?? "Voir mes paiements")}
            </button>
          ) : null}
          {canCancel ? (
            <button
              type="button"
              onClick={openCancellation}
              disabled={loading || Boolean(busy)}
              className="ij-login-button inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
            >
              <CircleX className="h-4 w-4" aria-hidden />
              {busy === "cancel" ? "Ouverture..." : "Résilier mon abonnement"}
            </button>
          ) : null}
        </div>
      ) : launchOfferPlan ? (
        // Pendant l'essai, la souscription n'est pas proposée (décision du 27/10/2026) ; tant qu'elle est
        // fermée, la demande « Me prévenir de l'ouverture » l'est : elle sert justement à la fin de l'essai.
        <LaunchOfferNotice
          audience="account"
          openingSource={offer.status === "ready" && !offer.open ? openingSource : undefined}
        />
      ) : !userId && !loading && launch.active ? (
        <LaunchOfferNotice audience="visitor" />
      ) : checkingAccount || offer.status === "loading" || (!userId && launch.pending) ? (
        <div
          role="status"
          aria-busy="true"
          aria-label="Chargement de l’offre"
          className={`flex flex-col gap-2 sm:flex-row ${className}`}
        >
          <div aria-hidden className="h-11 w-full animate-pulse rounded-md bg-muted sm:w-64" />
        </div>
      ) : offer.status === "error" ? (
        <div role="alert" className="text-sm leading-relaxed text-brand-navy/80">
          <p>L’offre n’a pas pu être chargée. Ce n’est pas une fermeture des souscriptions.</p>
          <button
            type="button"
            onClick={reloadOffer}
            className="ij-login-button mt-2 inline-flex items-center justify-center px-4 py-2 text-sm font-semibold"
          >
            Réessayer
          </button>
        </div>
      ) : (
        <>
          {offerOpen ? (
            <div className={`flex flex-col gap-2 sm:flex-row ${className}`}>
              <button
                type="button"
                onClick={openCheckoutReview}
                ref={checkoutTriggerRef}
                disabled={loading || Boolean(busy)}
                className="ij-signup-button inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
              >
                <CreditCard className="h-4 w-4" />
                {purchaseLabel}
              </button>
              {!hideHelper ? (
                <span className="inline-flex items-center justify-center px-3 py-2 text-xs font-semibold text-muted-foreground">
                  {trialAvailable
                    ? `${ANALYSIS_TRIAL_LABEL} · abonnement résiliable depuis Mon compte`
                    : ANALYSIS_SUBSCRIPTION_ONLY_LABEL}
                </span>
              ) : null}
            </div>
          ) : (
            // Offre fermée : le bouton principal est la demande d'information, pas un achat.
            <div className={`text-sm leading-relaxed text-brand-navy/80 ${className}`}>
              <OfferOpeningRequest source={openingSource} className="mt-0" primary />
              <p role="status" className="mt-3 font-medium">
                Tarif prévu : {offerLabel}. Pas encore souscriptible.
              </p>
              <p className="mt-1">
                Vous pouvez explorer gratuitement le catalogue.{" "}
                <Link href="/legal" className="underline">
                  Voir les mentions légales
                </Link>
                .
              </p>
            </div>
          )}
        </>
      )}

      <Dialog open={checkoutOpen} onOpenChange={(open) => !busy && setCheckoutOpen(open)}>
        <DialogContent
          className="max-h-[92vh] overflow-y-auto sm:max-w-xl"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            checkoutTriggerRef.current?.focus();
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
                {schedule ? <CheckoutSchedule schedule={schedule} /> : null}
                <p className="mt-3 text-xs text-muted-foreground">
                  Carte bancaire requise. Résiliable à tout moment : la résiliation empêche le
                  prélèvement suivant. Stripe affiche le montant et la périodicité avant
                  confirmation.
                </p>
              </>
            )}
            <p data-testid="checkout-withdrawal" className="mt-2 text-xs text-muted-foreground">
              Droit de rétractation : 14 jours à compter de la souscription. Pour l’exercer,
              utilisez le lien « {WITHDRAWAL_PAGE_LINK.label} », en bas de chaque page du site et
              dans Mon compte, après connexion.{" "}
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
              onClick={() => setCheckoutOpen(false)}
              disabled={Boolean(busy)}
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
              {busy === "checkout" ? "Redirection…" : "Commander avec obligation de paiement"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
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

/**
 * Essai gratuit à l'inscription : à la place du bouton d'achat, pour un compte en essai ou un
 * visiteur. Aucun paiement n'est proposé ; la mention donne les règles de l'essai (textes de
 * `src/lib/launch-offer.ts`). Un compte en essai peut demander à être prévenu de l'ouverture tant
 * que la souscription est fermée (`openingSource`). Après l'essai, le compte voit le parcours
 * habituel (souscription, ou « Me prévenir de l'ouverture » tant qu'elle est fermée).
 */
function LaunchOfferNotice({
  audience,
  openingSource,
}: {
  audience: "account" | "visitor";
  /** Compte en essai, souscription fermée : « Me prévenir de l'ouverture », demandé depuis cette page. */
  openingSource?: OfferOpeningConsentSource;
}) {
  return (
    <div
      role="status"
      data-testid="launch-offer-notice"
      className="rounded-lg border border-gold/30 bg-gold/10 p-3 text-sm leading-relaxed text-brand-navy"
    >
      <p>{launchOfferText(audience)}</p>
      {openingSource ? <OfferOpeningRequest source={openingSource} className="mt-3" /> : null}
      {audience === "visitor" ? (
        <Link
          href={loginPathWithRedirect("/sales", { reason: "offre" })}
          className="mt-2 inline-flex min-h-11 items-center font-semibold text-gold-text underline underline-offset-4"
        >
          Créer mon compte gratuit
        </Link>
      ) : null}
    </div>
  );
}

function checkoutReturnBanner({
  checkoutReturn,
  signedIn,
  activation,
}: {
  checkoutReturn: CheckoutReturn;
  signedIn: boolean;
  activation: ActivationState;
}): { title: string; text: string; activated?: true } | null {
  if (checkoutReturn === "cancelled") {
    return {
      title: "Paiement annulé.",
      text: "Vous pouvez reprendre la souscription quand vous le souhaitez.",
    };
  }
  if (!checkoutReturn || !signedIn) return null;
  if (activation === "active") {
    return {
      title: "Abonnement confirmé.",
      text: "Votre accès Analyse est activé : toutes les ventes sont ouvertes.",
      activated: true,
    };
  }
  if (activation === "timeout") {
    return {
      title: "Abonnement confirmé.",
      text: "L’activation prend plus de temps que prévu. Actualisez la page dans quelques minutes : votre accès apparaîtra dès qu’elle sera terminée.",
    };
  }
  return {
    title: "Abonnement confirmé, activation en cours.",
    text: "Votre accès Analyse sera disponible dans quelques secondes.",
  };
}

/**
 * End of access shown on the portal button.  For a renewal that failed (`past_due`),
 * `current_period_end` holds the start of the unpaid period (already past): access
 * actually ends with the grace period, computed as in `plans.ts`.
 */
function formatAccessEnd(
  currentPeriodEnd: string | null,
  billing: Pick<
    PlanBilling,
    "status" | "graceEndsAt" | "hasStripeCustomer" | "renewal"
  > | null = null,
): string | null {
  const value =
    billing?.status === "past_due"
      ? (billing.graceEndsAt ?? pastDueGraceEnd(currentPeriodEnd))
      : currentPeriodEnd;
  const formatted = formatShortDate(value, "");
  if (!formatted) return null;
  if (billing?.renewal?.kind === "renews") {
    return `Mon abonnement · prochain prélèvement le ${formatted}`;
  }
  if (billing?.renewal?.kind === "ends") return `Mon abonnement · accès jusqu’au ${formatted}`;
  // Abonnement en cours, sans savoir s'il se renouvelle ou s'arrête : la date est l'échéance mensuelle,
  // pas la fin d'un accès à durée fixe comme l'ancien accès de 30 jours.
  if (
    billing?.hasStripeCustomer &&
    (billing.status === "active" || billing.status === "trialing")
  ) {
    return `Mon abonnement · échéance le ${formatted}`;
  }
  return `Actif jusqu'au ${formatted}`;
}
