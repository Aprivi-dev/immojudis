import type { BillingSessionResponse } from "@/lib/billing";
import { parseLaunchOfferResponse } from "@/lib/launch-offer-response";
import {
  OFFER_OPENING_CONSENT_VERSION,
  OFFER_OPENING_SURVEY_VERSION,
  type OfferOpeningConsentSource,
  type OfferOpeningSurveyProfile,
} from "@/lib/offer-opening-consent";
import type { OfferOpeningNotificationResponse } from "@/lib/offer-opening-notification";
import type { PlanCode, PlanEntitlements } from "@/lib/plans";
import { apiRequest, authHeaders, readJson } from "@/lib/client-api-core";

// Ces appels gardent `fetch` au lieu d'`apiRequest` : ce module est chargé sur toutes les pages, et
// /annonce-exemple pesait 185 467 octets pour un budget de build de 187 000 (17/12/2026). Les passer
// par `apiRequest` (délais compris) se fera avec une mesure de chaque page. Seule la lecture des
// droits y passe déjà : la recherche filtrée l'attend avant toute liste, elle ne peut pas pendre.

export type BillingOfferResponse = {
  configured: boolean;
  /**
   * Pour les onglets chargés avant un déploiement : sans ce champ, leur code annoncerait un essai avant
   * paiement. Le code actuel ne le lit pas.
   */
  trialAvailable: false;
  label: string;
  /** Achat du déblocage d'une vente à l'unité : ouvert ou non, libellé (« 19 € TTC ») et montant. */
  saleUnlock: { open: boolean; label: string; amountCents: number };
  /**
   * Compte connecté : montant des achats à l'unité qui serait déduit du premier mois d'abonnement
   * Analyse s'il souscrivait maintenant. `null` : inconnu (visiteur, ou lecture impossible).
   */
  firstMonthDeductionCents: number | null;
};

export async function fetchBillingOffer(): Promise<BillingOfferResponse> {
  // L'offre est publique : un visiteur sans session doit aussi savoir si la souscription est
  // ouverte (sinon la page afficherait « paiement indisponible » à tort).
  const headers = await authHeaders().catch((): HeadersInit => ({}));
  const response = await fetch("/api/billing/offer", {
    headers,
    cache: "no-store",
  });
  return readJson<BillingOfferResponse>(response);
}

/**
 * État de l'offre de lancement (public, identique pour tous, mis en cache au CDN 30 s). `null` :
 * réponse illisible. Une erreur réseau ou HTTP lève : l'appelant retombe sur « pas d'offre ».
 */
export async function fetchLaunchOffer(): Promise<boolean | null> {
  const response = await fetch("/api/launch-offer");
  return parseLaunchOfferResponse(await readJson<unknown>(response));
}

export async function fetchAccessPlan(): Promise<{ plan: PlanEntitlements }> {
  return apiRequest<{ plan: PlanEntitlements }>("/api/feature-entitlements?scope=plan");
}

export async function startAnalyseCheckout(args: {
  plan?: Exclude<PlanCode, "decouverte">;
  consent: {
    termsAccepted: true;
    termsVersion: string;
    privacyVersion: string;
    paymentObligationAcknowledged: true;
    immediatePerformanceRequested: true;
    withdrawalInformationAcknowledged: true;
  };
  /** Déduction annoncée par le récapitulatif : le serveur refuse le paiement si elle a changé. */
  announcedDeductionCents: number | null;
  /** Fiche de la vente à retrouver au retour du paiement. */
  returnTo?: string;
}): Promise<BillingSessionResponse> {
  const response = await fetch("/api/billing/checkout", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(await authHeaders()),
    },
    body: JSON.stringify({ ...args, plan: args.plan ?? "analyse" }),
  });

  return readJson<BillingSessionResponse>(response);
}

export async function openBillingPortal(): Promise<BillingSessionResponse> {
  const response = await fetch("/api/billing/portal", {
    method: "POST",
    headers: await authHeaders(),
  });

  return readJson<BillingSessionResponse>(response);
}

/**
 * Opens the cancellation form of the Stripe portal directly.  The subscription is resolved
 * by the server from the signed-in user's own row: only the intent is sent.
 */
export async function openSubscriptionCancellation(): Promise<BillingSessionResponse> {
  const response = await fetch("/api/billing/portal", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify({ intent: "cancel" }),
  });

  return readJson<BillingSessionResponse>(response);
}

export async function fetchOfferOpeningNotification(): Promise<OfferOpeningNotificationResponse> {
  const response = await fetch("/api/billing/opening-notification", {
    headers: await authHeaders(),
    cache: "no-store",
  });
  return readJson<OfferOpeningNotificationResponse>(response);
}

/**
 * Explicit opt-in, with the page it was made on, or withdrawal (`null`), to be told once when
 * subscriptions open.
 */
export async function updateOfferOpeningNotification(
  consentSource: OfferOpeningConsentSource | null,
): Promise<OfferOpeningNotificationResponse> {
  const response = await fetch("/api/billing/opening-notification", {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify(
      consentSource
        ? { enabled: true, consentTextVersion: OFFER_OPENING_CONSENT_VERSION, consentSource }
        : { enabled: false },
    ),
  });
  return readJson<OfferOpeningNotificationResponse>(response);
}

/** The optional answers of the qualified waiting list; every field may stay empty. */
export type OfferOpeningSurveyAnswers = {
  profile: OfferOpeningSurveyProfile | null;
  salesPerMonth: number | null;
  priceTooExpensiveEur: number | null;
  priceCheapEur: number | null;
  interviewAccepted: boolean;
};

export async function updateOfferOpeningSurvey(
  answers: OfferOpeningSurveyAnswers,
): Promise<OfferOpeningNotificationResponse> {
  const response = await fetch("/api/billing/opening-notification", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify({ ...answers, surveyTextVersion: OFFER_OPENING_SURVEY_VERSION }),
  });
  return readJson<OfferOpeningNotificationResponse>(response);
}
