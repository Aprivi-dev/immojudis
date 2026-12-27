import { useEffect, useRef, useState } from "react";
import CreditCard from "lucide-react/dist/esm/icons/credit-card.js";
import CircleX from "lucide-react/dist/esm/icons/circle-x.js";
import Settings from "lucide-react/dist/esm/icons/settings.js";
import { LoadBoundary } from "@/components/ui/load-boundary";
import { toast } from "@/lib/toast";
import { useAccessPlanQuery } from "@/hooks/use-access-plan";
import { useAuth } from "@/hooks/use-auth";
import { useBillingOffer, type BillingOfferSource } from "@/hooks/use-billing-offer";
import { useLaunchOffer } from "@/hooks/use-launch-offer";
import { useCheckoutReturn, type CheckoutReturn } from "@/hooks/use-checkout-return";
import { useOffersSaleReturn } from "@/hooks/use-offers-sale-return";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatShortDate } from "@/lib/format/dates";
import { launchOfferText } from "@/lib/launch-offer";
import { loginPathWithRedirect } from "@/lib/navigation";
import { openBillingPortal, openSubscriptionCancellation } from "@/lib/client-billing";
import { billingPortalActions, pastDueGraceEnd, type PlanBilling } from "@/lib/plans";
import type { OfferOpeningConsentSource } from "@/lib/offer-opening-consent";
import {
  ANALYSIS_SUBSCRIPTION_ONLY_LABEL,
  ANALYSIS_TRIAL_LABEL,
  resolveAnalysisOfferLabel,
  STRIPE_CHECKOUT_TRIAL_OFFERED,
} from "@/lib/analysis-offer";
import { CheckoutReviewDialog } from "@/components/CheckoutReviewDialogLazy";
import { OfferOpeningRequest } from "@/components/OfferOpeningRequestLazy";
import { ANALYSIS_MONTHLY_PRICE_TEXT } from "@/lib/subscription-schedule";
import { userMessage } from "@/lib/user-messages";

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
  const [busy, setBusy] = useState<"portal" | "cancel" | null>(null);
  /** Récapitulatif avant paiement ; `count` : chaque ouverture en repart d'un neuf (dates, accords). */
  const [review, setReview] = useState({ count: 0, open: false });
  const checkoutTriggerRef = useRef<HTMLButtonElement>(null);
  const bannerRef = useRef<HTMLParagraphElement>(null);
  const activationStartedAt = useRef<number | null>(null);
  /** Nombre de « Actualiser » : chacun relit l'accès tout de suite, puis reprend l'attente. */
  const [activationRetries, setActivationRetries] = useState(0);

  const offerOpen = offer.status === "ready" && offer.open;
  const trialAvailable =
    offer.status === "ready" ? offer.trialAvailable : STRIPE_CHECKOUT_TRIAL_OFFERED;
  const offerLabel = (offer.status === "ready" ? offer.label : null) ?? resolveAnalysisOfferLabel();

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
    timer = setTimeout(poll, activationRetries ? 0 : ACTIVATION_POLL_INTERVAL_MS);

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [checkoutReturn, userId, planState, hasAnalysis, refetchPlan, activationRetries]);

  function retryActivation() {
    activationStartedAt.current = null;
    setActivationRetries((count) => count + 1);
  }

  const portal = billingPortalActions(entitlements);
  // Payé, activation attendue : un second abonnement serait refusé, l'achat n'est plus proposé.
  const awaitingActivation = checkoutReturn === "success" && Boolean(userId) && !portal.manage;
  const checkingAccount = loading || (Boolean(userId) && planState === "loading");

  function redirectToLogin() {
    const redirect =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/offres";
    router.push(loginPathWithRedirect(redirect, { reason: "offre" }));
  }

  function openCheckoutReview() {
    if (loading || busy || !offerOpen) return;
    if (!user) {
      redirectToLogin();
      return;
    }

    setReview(({ count }) => ({ count: count + 1, open: true }));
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
  const purchaseLabel = trialAvailable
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

      {portal.manage ? (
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
          {portal.cancel ? (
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
      ) : awaitingActivation ? (
        activation === "timeout" ? (
          <div className={`flex flex-col gap-2 sm:flex-row ${className}`}>
            <button
              type="button"
              onClick={retryActivation}
              className="ij-signup-button inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold"
            >
              Actualiser
            </button>
            <Link
              href="/contact"
              className="ij-login-button inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold"
            >
              Écrire au support
            </Link>
          </div>
        ) : null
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

      {portal.pastInvoices && !awaitingActivation ? (
        <button
          type="button"
          onClick={openPortal}
          disabled={loading || Boolean(busy)}
          className="ij-login-button mt-2 inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy === "portal" ? "Ouverture..." : "Voir mes factures"}
        </button>
      ) : null}

      {review.count > 0 ? (
        <LoadBoundary fallback={<CheckoutReviewUnavailable />}>
          <CheckoutReviewDialog
            key={review.count}
            open={review.open}
            onClose={() => setReview(({ count }) => ({ count, open: false }))}
            returnFocusTo={checkoutTriggerRef}
            offer={offer}
            offerOpen={offerOpen}
            offerLabel={offerLabel}
            trialAvailable={trialAvailable}
            reloadOffer={reloadOffer}
            saleReturnPath={saleReturnPath}
          />
        </LoadBoundary>
      ) : null}
    </>
  );
}

/** Le récapitulatif ne s'est pas téléchargé : le reste de la page reste utilisable. */
function CheckoutReviewUnavailable() {
  return (
    <div role="alert" className="mt-3 text-sm leading-relaxed text-brand-navy/80">
      <p>Le récapitulatif n’a pas pu être chargé. Rien n’a été prélevé.</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="ij-login-button mt-2 inline-flex items-center justify-center px-4 py-2 text-sm font-semibold"
      >
        Recharger la page
      </button>
    </div>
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
      text: "L’activation prend plus de temps que prévu. Actualisez dans quelques minutes. Si votre accès n’apparaît toujours pas, écrivez-nous depuis la page Contact.",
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
