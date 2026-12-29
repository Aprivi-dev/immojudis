import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { LEGAL_DOCUMENTS, publicLegalPublisher } from "@/lib/legal-documents";
import { withdrawalInformationLines } from "@/lib/withdrawal-form";
import { WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";
import { resolveTransactionalEmailConfig } from "@/lib/email-alerts";
import {
  areAllConfirmationsSent,
  type ConfirmationOrder,
  type ConfirmationOutcome,
  ConfirmationAbandonedError,
  ConfirmationNotSendableError,
  ConfirmationPostponedError,
  deliverConfirmationOnce,
  listRetryableConfirmations,
  OrderRevokedError,
} from "@/lib/commercial-confirmation-delivery";
import { errorCode } from "@/lib/log-error-code";
import { openSendGate, type SendGate } from "@/lib/resend-limits";
import { REVOKED_PAYMENT_STATES, revokedSaleUnlockSessions } from "@/lib/sale-unlock-purchase";
import { sendTrackedEmail } from "@/lib/send-tracked-email";
import { ConfigurationError } from "@/lib/api-errors";
import {
  getStripe,
  invoicePaymentSettled,
  PAYMENT_READ_OPTIONS,
  readStripePaymentState,
  stripeObjectId,
} from "@/lib/billing-stripe";
import { unitPurchaseDeductionCentsOf } from "@/lib/billing-unit-deduction";
import { subscriptionRenewal } from "@/lib/subscription-renewal";
import { paidPurchasesDeductionText } from "@/lib/subscription-schedule";
import { formatDate, formatDateTime } from "@/lib/format/dates";
import {
  ANALYSIS_TRIAL_OFFER_CODE,
  ANALYSIS_RECURRING_CURRENCY,
  ANALYSIS_RECURRING_LABEL,
  ANALYSIS_SUBSCRIPTION_BILLING_MODEL,
  ANALYSIS_SUBSCRIPTION_OFFER_CODE,
  ANALYSIS_SUBSCRIPTION_ONLY_LABEL,
  ANALYSIS_TRIAL_LABEL,
  resolveAnalysisOfferLabel,
  SALE_UNLOCK_CURRENCY,
  SALE_UNLOCK_OFFER_CODE,
  VAT_EXEMPTION_INVOICE_MENTION,
} from "@/lib/analysis-offer";
import { asRecord, escapeHtml, numberValue, stringValue } from "@/lib/guards";
import {
  emailBreakable,
  emailHeading,
  emailLayout,
  emailLink,
  emailParagraph,
} from "@/lib/email-layout";
import { normalizeEmail } from "@/lib/account";

export const checkoutConsentSchema = z.object({
  termsAccepted: z.literal(true),
  termsVersion: z.literal(LEGAL_DOCUMENTS.terms.version),
  privacyVersion: z.literal(LEGAL_DOCUMENTS.privacy.version),
  paymentObligationAcknowledged: z.literal(true),
  immediatePerformanceRequested: z.literal(true),
  withdrawalInformationAcknowledged: z.literal(true),
});

export type CheckoutConsent = z.infer<typeof checkoutConsentSchema>;

/**
 * Consentement de l'achat d'une vente à l'unité : celui de l'abonnement, plus la renonciation
 * expresse au droit de rétractation pour un contenu numérique fourni immédiatement (l'analyse de la
 * vente s'ouvre dès le paiement). Un consentement sans elle est refusé.
 */
export const saleUnlockConsentSchema = checkoutConsentSchema.extend({
  withdrawalWaiverAcknowledged: z.literal(true),
});

export type SaleUnlockConsent = z.infer<typeof saleUnlockConsentSchema>;

/** Objet de l'acceptation de l'achat à l'unité (colonne `purpose`). */
const SALE_UNLOCK_ACCEPTANCE_PURPOSE = "sale_unlock_purchase";
/** Objet de l'acceptation de l'abonnement Analyse (colonne `purpose`). */
export const ANALYSIS_ACCEPTANCE_PURPOSE = "analyse_checkout";

/** Ce que la confirmation dit de l'achat à l'unité : vente débloquée, ou crédit. */
export type SaleUnlockConfirmationOutcome = "unlocked" | "credit";

export type CommercialAcceptanceOffer = {
  priceId: string;
  amountCents?: number | null;
  currency?: string;
  recurringInterval?: string | null;
  recurringIntervalCount?: number | null;
};

export function assertCommercialConfirmationReadiness(
  env: Pick<NodeJS.ProcessEnv, string> = process.env,
): void {
  const config = resolveTransactionalEmailConfig(env);
  if (!config.configured) {
    throw new ConfigurationError(
      `Confirmation contractuelle indisponible: ${config.missing.join(", ")}. Le checkout est suspendu.`,
    );
  }
}

export async function recordCommercialAcceptance({
  acceptanceId,
  auth,
  consent,
  checkoutSessionId,
  checkoutCreatedAt,
  requestId,
  userAgent,
  offer,
}: {
  acceptanceId: string;
  auth: SupabaseAuthContext;
  consent: CheckoutConsent;
  checkoutSessionId: string;
  checkoutCreatedAt: string;
  requestId: string | null;
  userAgent: string | null;
  offer: CommercialAcceptanceOffer;
}): Promise<void> {
  const email =
    normalizeEmail(typeof auth.claims.email === "string" ? auth.claims.email : null) || null;
  const currency = offer.currency ?? ANALYSIS_RECURRING_CURRENCY;
  const offerLabel = resolveAnalysisOfferLabel();
  const { error } = await supabaseAdmin.from("commercial_acceptances").insert({
    id: acceptanceId,
    user_id: auth.userId,
    purpose: ANALYSIS_ACCEPTANCE_PURPOSE,
    terms_version: consent.termsVersion,
    terms_sha256: LEGAL_DOCUMENTS.terms.sha256,
    privacy_version: consent.privacyVersion,
    privacy_sha256: LEGAL_DOCUMENTS.privacy.sha256,
    offer_code: ANALYSIS_SUBSCRIPTION_OFFER_CODE,
    amount_cents: offer.amountCents ?? null,
    currency,
    terms_accepted: consent.termsAccepted,
    payment_obligation_acknowledged: consent.paymentObligationAcknowledged,
    immediate_performance_requested: consent.immediatePerformanceRequested,
    withdrawal_information_acknowledged: consent.withdrawalInformationAcknowledged,
    requester_email_hash: digest(email),
    request_id: requestId,
    user_agent_hash: digest(userAgent),
    checkout_session_id: checkoutSessionId,
    checkout_created_at: checkoutCreatedAt,
    evidence: {
      source: "checkout_confirmation_dialog",
      offer_label: offerLabel,
      amount_cents: offer.amountCents ?? null,
      currency,
      price_id: offer.priceId,
      billing_model: ANALYSIS_SUBSCRIPTION_BILLING_MODEL,
      // Forme commune à toutes les preuves : les anciennes peuvent porter un essai.
      trial_days: 0,
      trial_label: null,
      recurring_label: ANALYSIS_SUBSCRIPTION_ONLY_LABEL,
      payment_method_required: true,
      recurring_interval: offer.recurringInterval ?? null,
      recurring_interval_count: offer.recurringIntervalCount ?? null,
    },
  });
  if (error) throw error;
}

/**
 * Preuve de l'acceptation avant la session d'achat d'une vente à l'unité. Même table que
 * l'abonnement ; l'objet (`sale_unlock_purchase`), le code d'offre et la renonciation au droit de
 * rétractation la distinguent. La renonciation est portée par `evidence` tant que la table n'a pas de
 * colonne dédiée.
 */
export async function recordSaleUnlockAcceptance({
  acceptanceId,
  auth,
  consent,
  checkoutSessionId,
  checkoutCreatedAt,
  requestId,
  userAgent,
  priceId,
  amountCents,
  saleId,
  purchaseId,
}: {
  acceptanceId: string;
  auth: SupabaseAuthContext;
  consent: SaleUnlockConsent;
  checkoutSessionId: string;
  checkoutCreatedAt: string;
  requestId: string | null;
  userAgent: string | null;
  priceId: string;
  amountCents: number;
  saleId: string;
  purchaseId: string;
}): Promise<void> {
  const email =
    normalizeEmail(typeof auth.claims.email === "string" ? auth.claims.email : null) || null;
  const { error } = await supabaseAdmin.from("commercial_acceptances").insert({
    id: acceptanceId,
    user_id: auth.userId,
    purpose: SALE_UNLOCK_ACCEPTANCE_PURPOSE,
    terms_version: consent.termsVersion,
    terms_sha256: LEGAL_DOCUMENTS.terms.sha256,
    privacy_version: consent.privacyVersion,
    privacy_sha256: LEGAL_DOCUMENTS.privacy.sha256,
    offer_code: SALE_UNLOCK_OFFER_CODE,
    amount_cents: amountCents,
    currency: SALE_UNLOCK_CURRENCY,
    terms_accepted: consent.termsAccepted,
    payment_obligation_acknowledged: consent.paymentObligationAcknowledged,
    immediate_performance_requested: consent.immediatePerformanceRequested,
    withdrawal_information_acknowledged: consent.withdrawalInformationAcknowledged,
    requester_email_hash: digest(email),
    request_id: requestId,
    user_agent_hash: digest(userAgent),
    checkout_session_id: checkoutSessionId,
    checkout_created_at: checkoutCreatedAt,
    evidence: {
      source: "sale_unlock_checkout_dialog",
      offer_label: SALE_UNLOCK_OFFER_LABEL,
      amount_cents: amountCents,
      currency: SALE_UNLOCK_CURRENCY,
      price_id: priceId,
      billing_model: "one_time_payment",
      sale_id: saleId,
      purchase_id: purchaseId,
      payment_method_required: true,
      withdrawal_waiver_acknowledged: consent.withdrawalWaiverAcknowledged,
    },
  });
  if (error) throw error;
}

/**
 * La renonciation expresse au droit de rétractation a-t-elle été cochée avant le paiement de l'achat ?
 * Lu dans la preuve d'acceptation écrite par `recordSaleUnlockAcceptance`.
 */
export function withdrawalWaiverAcknowledged(evidence: unknown): boolean {
  return asRecord(evidence).withdrawal_waiver_acknowledged === true;
}

const SALE_UNLOCK_OFFER_LABEL = "Déblocage d’une vente à l’unité";

const IMMEDIATE_ACCESS_LINE =
  "Exécution : accès immédiat demandé avant la fin du délai de rétractation.";

type ConfirmedOrder = ConfirmationOrder & {
  userId: string;
  /**
   * Achat à l'unité : ce que le paiement vient de donner. Absent (relance d'un envoi échoué) : l'accès a pu
   * être retiré depuis, l'achat est relu ; la confirmation explique les deux issues possibles.
   */
  saleUnlockOutcome?: SaleUnlockConfirmationOutcome;
  /**
   * Relance d'un envoi échoué : l'abonnement a pu être remboursé depuis, son paiement est relu chez Stripe.
   * Lecture impossible : rien ne part, et le passage suivant réessaie sans qu'un essai soit compté.
   */
  retried?: boolean;
};

/** `gate` : arrêt de la relance en cours, que ferme un refus de Resend pour quota. */
export async function sendCommercialConfirmation(
  order: ConfirmedOrder,
  gate?: SendGate,
): Promise<ConfirmationOutcome> {
  const { acceptanceId, userId } = order;
  return deliverConfirmationOnce(order, async () => {
    const config = resolveTransactionalEmailConfig();
    const { data: authUser, error: authError } = await supabaseAdmin.auth.admin.getUserById(userId);
    // Ce code seulement : un 404 sans lui peut venir d'une passerelle, donc d'une panne.
    if (errorCode(authError) === "user_not_found") {
      throw new ConfirmationAbandonedError("Compte supprimé.");
    }
    if (authError) throw authError;
    const recipient = authUser.user?.email?.trim();
    if (!recipient) {
      throw new ConfirmationNotSendableError("Adresse email du compte indisponible.");
    }
    const { apiKey, from, appUrl } = config;
    if (!config.configured || !apiKey || !from || !appUrl) {
      throw new ConfirmationNotSendableError(
        `Configuration email incomplète: ${config.missing.join(", ")}`,
      );
    }
    const content = await confirmationContent(order, appUrl);
    return {
      recipient,
      send: () =>
        sendTrackedEmail({
          apiKey,
          idempotencyKey: `immojudis-contract-${acceptanceId}`,
          templateKey: "commercial_confirmation",
          userId,
          fetchImpl: fetch,
          message: { from, to: recipient, ...content },
          category: "acceptance",
        }).catch((error: unknown) => {
          gate?.refused(error);
          throw error;
        }),
    };
  });
}

async function confirmationContent(
  { acceptanceId, checkoutSessionId, userId, paidAt, saleUnlockOutcome, retried }: ConfirmedOrder,
  appUrl: string,
): Promise<ConfirmationContent> {
  const { data: acceptance, error: acceptanceError } = await supabaseAdmin
    .from("commercial_acceptances")
    .select(
      "offer_code,amount_cents,currency,evidence,terms_version,terms_sha256,privacy_version,privacy_sha256",
    )
    .eq("id", acceptanceId)
    .maybeSingle();
  if (acceptanceError) throw acceptanceError;
  if (acceptance?.offer_code === SALE_UNLOCK_OFFER_CODE) {
    if (
      !saleUnlockOutcome &&
      (await revokedSaleUnlockSessions([checkoutSessionId])).has(checkoutSessionId)
    ) {
      throw new OrderRevokedError();
    }
    const accepted = {
      termsVersion: acceptance.terms_version,
      termsSha256: acceptance.terms_sha256,
      privacyVersion: acceptance.privacy_version,
    };
    return saleUnlockConfirmationContent({
      appUrl,
      evidence: asRecord(acceptance.evidence),
      amountCents: acceptance.amount_cents,
      currency: acceptance.currency,
      accepted,
      paidAt,
      checkoutSessionId,
      outcome: saleUnlockOutcome,
    });
  }
  if (retried) {
    const revoked = await subscriptionOrderRevoked(checkoutSessionId).catch((error: unknown) => {
      throw new ConfirmationPostponedError(`Paiement illisible chez Stripe (${errorCode(error)}).`);
    });
    if (revoked) throw new OrderRevokedError();
  }
  const { data: subscription, error: subscriptionError } = await supabaseAdmin
    .from("user_subscriptions")
    .select("status,current_period_end,stripe_subscription_id,metadata")
    .eq("user_id", userId)
    .maybeSingle();
  if (subscriptionError) throw subscriptionError;

  // L'ancien accès de 30 jours sans renouvellement n'est décrit que pour une acceptation qui le porte
  // explicitement (ancien code d'offre). Une acceptation illisible ou absente est décrite comme
  // l'offre actuelle, l'abonnement mensuel : jamais comme un « accès 30 jours ».
  const isRecurringOffer =
    !acceptance?.offer_code ||
    acceptance.offer_code === ANALYSIS_TRIAL_OFFER_CODE ||
    acceptance.offer_code === ANALYSIS_SUBSCRIPTION_OFFER_CODE;
  const evidence = asRecord(acceptance?.evidence);
  const trialDays = numberValue(evidence.trial_days) ?? 0;
  const offerLabel =
    typeof evidence.offer_label === "string"
      ? evidence.offer_label
      : isRecurringOffer
        ? resolveAnalysisOfferLabel()
        : "Immojudis Analyse — 30 jours";
  const subscriptionEvidence = asRecord(subscription?.metadata);
  const amountCents =
    acceptance?.amount_cents ?? numberValue(subscriptionEvidence.stripe_price_amount_cents);
  const currency =
    acceptance?.currency ??
    stringValue(subscriptionEvidence.stripe_price_currency) ??
    ANALYSIS_RECURRING_CURRENCY;
  // Périodicité : celle enregistrée avec l'acceptation (le Price relu au paiement), à défaut celle
  // de l'abonnement synchronisé.
  const interval =
    stringValue(evidence.recurring_interval) ??
    stringValue(subscriptionEvidence.stripe_price_interval);
  const intervalCount =
    numberValue(evidence.recurring_interval_count) ??
    numberValue(subscriptionEvidence.stripe_price_interval_count);
  const recurringPrice =
    amountCents != null
      ? `Tarif : ${formatMoney(amountCents, currency)}${formatInterval(interval, intervalCount)}`
      : "Tarif : montant affiché dans Stripe Checkout";
  const trialEnd = stringValue(subscriptionEvidence.stripe_trial_end);
  const paymentLines =
    isRecurringOffer && !trialEnd
      ? await subscriptionPaymentLines(checkoutSessionId, subscription)
      : [];
  const offerDescription = isRecurringOffer
    ? [
        trialDays > 0
          ? `${ANALYSIS_TRIAL_LABEL}, ${ANALYSIS_RECURRING_LABEL.toLocaleLowerCase("fr-FR")}.`
          : `${ANALYSIS_SUBSCRIPTION_ONLY_LABEL}.`,
        recurringPrice,
        "L’abonnement est conclu sans durée limitée et prélevé automatiquement chaque mois, à la même date, jusqu’à sa résiliation. Vous pouvez le résilier à tout moment depuis la page « Mon compte » : la résiliation prend effet à la fin de la période mensuelle en cours.",
        trialEnd ? `Fin de l’essai prévue le : ${formatDateTime(trialEnd, trialEnd)}` : null,
        trialEnd ? `Premier prélèvement prévu le : ${formatDateTime(trialEnd, trialEnd)}` : null,
        ...paymentLines,
      ]
        .filter((line): line is string => Boolean(line))
        .join("\n")
    : acceptance?.amount_cents != null
      ? `${formatMoney(acceptance.amount_cents, acceptance.currency)}, paiement unique sans renouvellement automatique.`
      : "Accès Analyse selon les conditions indiquées au paiement.";

  // Le courriel cite ce que le client a accepté (version et empreinte enregistrées avec
  // l'acceptation), pas la version en vigueur le jour de l'envoi ou de la relance.
  const accepted = {
    termsVersion: acceptance?.terms_version ?? LEGAL_DOCUMENTS.terms.version,
    termsSha256: acceptance?.terms_sha256 ?? LEGAL_DOCUMENTS.terms.sha256,
    privacyVersion: acceptance?.privacy_version ?? LEGAL_DOCUMENTS.privacy.version,
  };
  const links = confirmationLinks(appUrl);
  const orderedOn = formatDateTime(paidAt, paidAt);
  const withdrawalLines = withdrawalInformationLines({
    publisher: publicLegalPublisher(),
    withdrawalUrl: links.withdrawalUrl,
    orderedOn,
  });
  const subject = isRecurringOffer
    ? "Confirmation de votre abonnement Immojudis Analyse"
    : "Confirmation de votre commande Immojudis Analyse";
  const text = [
    subject,
    "",
    `Offre : ${offerLabel}`,
    offerDescription,
    `Commande confirmée le : ${orderedOn}`,
    `Référence : ${checkoutSessionId}`,
    `Conditions acceptées : version ${accepted.termsVersion}`,
    `Politique de confidentialité : version ${accepted.privacyVersion}`,
    IMMEDIATE_ACCESS_LINE,
    "",
    ...links.lines,
    "",
    ...withdrawalLines,
    "",
    `Empreinte SHA-256 des conditions acceptées : ${accepted.termsSha256}`,
  ].join("\n");
  const html = emailLayout({
    title: subject,
    preheader: `Offre : ${offerLabel}`,
    content: [
      emailHeading(
        `${isRecurringOffer ? "Abonnement" : "Commande"} Immojudis Analyse confirmé${isRecurringOffer ? "" : "e"}`,
      ),
      emailParagraph(
        `<strong>${escapeHtml(offerLabel)}</strong><br>${escapeHtml(offerDescription).replace(/\n/g, "<br>")}`,
      ),
      emailParagraph(
        `Commande confirmée le : ${escapeHtml(orderedOn)}<br>Référence : ${emailBreakable(checkoutSessionId)}`,
      ),
      emailParagraph(
        `Conditions version ${escapeHtml(accepted.termsVersion)} · Confidentialité version ${escapeHtml(accepted.privacyVersion)}`,
      ),
      emailParagraph(escapeHtml(IMMEDIATE_ACCESS_LINE)),
      links.html,
      emailParagraph(escapeHtml(withdrawalLines.join("\n")).replace(/\n/g, "<br>")),
      emailParagraph(
        `Empreinte SHA-256 des conditions acceptées : ${emailBreakable(accepted.termsSha256)}`,
        { marginBottom: 0 },
      ),
    ].join(""),
    footer: {},
  });
  return { subject, text, html };
}

/**
 * Le paiement de la première facture de l'abonnement est-il remboursé en totalité ou perdu en litige ? Même règle
 * que l'achat à l'unité (`REVOKED_PAYMENT_STATES`). Une première facture à 0 € n'a aucun paiement à rembourser.
 */
async function subscriptionOrderRevoked(checkoutSessionId: string): Promise<boolean> {
  const { invoice } = await getStripe().checkout.sessions.retrieve(
    checkoutSessionId,
    { expand: ["invoice.payments"] },
    PAYMENT_READ_OPTIONS,
  );
  if (!invoice) return false;
  if (typeof invoice === "string" || !invoice.payments) {
    throw new Error("Stripe checkout session: invoice payments not expanded.");
  }
  for (const payment of invoice.payments.data) {
    const paymentIntentId = stripeObjectId(payment.payment.payment_intent);
    if (!paymentIntentId || !invoicePaymentSettled(payment)) continue;
    if (REVOKED_PAYMENT_STATES.includes(await readStripePaymentState(paymentIntentId))) return true;
  }
  return false;
}

/**
 * Ce que la première facture de l'abonnement a encaissé, puis le prélèvement suivant. Rien n'est
 * recalculé : les montants payés viennent de la facture Stripe, la suite de l'abonnement synchronisé.
 * Un fait inconnu n'a pas de ligne ; l'email part quand même (il porte aussi le tarif et la périodicité).
 */
async function subscriptionPaymentLines(
  checkoutSessionId: string,
  subscription: Parameters<typeof subscriptionRenewal>[0] | null,
): Promise<string[]> {
  try {
    const session = await getStripe().checkout.sessions.retrieve(checkoutSessionId, {
      expand: ["invoice"],
    });
    const lines: string[] = [];
    const invoice = typeof session.invoice === "string" ? null : session.invoice;
    const settledAt = invoice?.status_transitions.paid_at;
    if (invoice?.status === "paid" && settledAt) {
      const discount = (invoice.total_discount_amounts ?? []).reduce(
        (sum, { amount }) => sum + amount,
        0,
      );
      // Les achats n'expliquent le montant payé que si toute la remise vient de leur bon, et si aucun
      // avoir du client chez Stripe ne le réduit encore.
      const deduction =
        discount > 0 &&
        discount === unitPurchaseDeductionCentsOf(session) &&
        invoice.amount_paid === invoice.total
          ? ` (${paidPurchasesDeductionText(invoice.total + discount, discount)})`
          : "";
      const date = formatDate(new Date(settledAt * 1000).toISOString());
      lines.push(
        `${invoice.amount_paid > 0 ? "Payé" : "Débité"} le ${date} : ${formatMoney(invoice.amount_paid, invoice.currency)} TTC${deduction}`,
      );
    }
    const renewal =
      subscription && subscription.stripe_subscription_id === stripeObjectId(session.subscription)
        ? subscriptionRenewal(subscription)
        : null;
    if (renewal?.kind === "renews") {
      lines.push(
        `Prélèvement suivant : ${formatMoney(renewal.amountCents, ANALYSIS_RECURRING_CURRENCY)} TTC le ${formatDate(subscription?.current_period_end)}, puis chaque mois jusqu’à résiliation`,
      );
    }
    return lines;
  } catch (error) {
    console.error("[billing] confirmation sent without the amount paid", errorCode(error));
    return [];
  }
}

type ConfirmationContent = { subject: string; text: string; html: string };

/**
 * Liens des confirmations de commande (abonnement et achat) : conditions générales, confidentialité,
 * page de rétractation et Mes droits, en lignes de texte et en paragraphe HTML.
 */
function confirmationLinks(appUrl: string): {
  withdrawalUrl: string;
  lines: string[];
  html: string;
} {
  const termsUrl = `${appUrl}${LEGAL_DOCUMENTS.terms.path}`;
  const privacyUrl = `${appUrl}${LEGAL_DOCUMENTS.privacy.path}`;
  const withdrawalUrl = `${appUrl}${WITHDRAWAL_PAGE_LINK.href}`;
  const rightsUrl = `${appUrl}/mes-droits`;
  return {
    withdrawalUrl,
    lines: [
      `Conditions générales : ${termsUrl}`,
      `Confidentialité : ${privacyUrl}`,
      `${WITHDRAWAL_PAGE_LINK.label} (droit de rétractation) : ${withdrawalUrl}`,
      `Exercer un droit sur vos données : ${rightsUrl}`,
    ],
    html: emailParagraph(
      `${emailLink(termsUrl, "Conditions générales")} · ${emailLink(privacyUrl, "Confidentialité")} · ${emailLink(withdrawalUrl, escapeHtml(WITHDRAWAL_PAGE_LINK.label))} · ${emailLink(rightsUrl, "Mes droits")}`,
    ),
  };
}

/**
 * Confirmation de l'achat d'une vente à l'unité (support durable) : objet, vente, montant, mention
 * de TVA, rappel de la renonciation au droit de rétractation et, pour un crédit, son explication.
 */
function saleUnlockConfirmationContent({
  appUrl,
  evidence,
  amountCents,
  currency,
  accepted,
  paidAt,
  checkoutSessionId,
  outcome,
}: {
  appUrl: string;
  evidence: Record<string, unknown>;
  amountCents: number | null;
  currency: string;
  accepted: { termsVersion: string; termsSha256: string; privacyVersion: string };
  paidAt: string;
  checkoutSessionId: string;
  outcome: SaleUnlockConfirmationOutcome | undefined;
}): ConfirmationContent {
  const saleId = stringValue(evidence.sale_id);
  const saleUrl = saleId ? `${appUrl}/sales/${encodeURIComponent(saleId)}` : null;
  const links = confirmationLinks(appUrl);
  const orderedOn = formatDateTime(paidAt, paidAt);
  const subject = "Confirmation de votre achat Immojudis : déblocage d’une vente";
  const amount =
    amountCents != null
      ? `Montant payé : ${formatMoney(amountCents, currency)}, paiement unique sans renouvellement.`
      : "Montant payé : celui affiché dans Stripe Checkout, paiement unique sans renouvellement.";
  const waiver =
    "Exécution immédiate et renonciation : avant le paiement, vous avez demandé l’accès immédiat à l’analyse de la vente et renoncé expressément à votre droit de rétractation, qui ne s’applique plus une fois cet accès fourni (article L. 221-28, 13°, du code de la consommation).";
  const result =
    outcome === "unlocked"
      ? "Résultat : la vente est débloquée sur votre compte."
      : outcome === "credit"
        ? "Résultat : cette vente n’était plus débloquable au moment du paiement (retirée de la publication, ou déjà débloquée sur votre compte). Votre paiement n’est pas perdu : un crédit a été ajouté à votre compte. Il permet de débloquer une autre vente de votre choix, depuis sa fiche, sans nouveau paiement."
        : "Résultat : la vente est débloquée sur votre compte. Si elle n’était plus débloquable au moment du paiement, un crédit a été ajouté à votre compte à la place : il permet de débloquer une autre vente de votre choix, sans nouveau paiement.";
  const lines = [
    subject,
    "",
    `Offre : ${SALE_UNLOCK_OFFER_LABEL}`,
    saleUrl ? `Vente : ${saleUrl}` : null,
    amount,
    VAT_EXEMPTION_INVOICE_MENTION,
    result,
    `Commande confirmée le : ${orderedOn}`,
    `Référence : ${checkoutSessionId}`,
    `Conditions acceptées : version ${accepted.termsVersion}`,
    `Politique de confidentialité : version ${accepted.privacyVersion}`,
    waiver,
    "",
    ...links.lines,
    "",
    `Empreinte SHA-256 des conditions acceptées : ${accepted.termsSha256}`,
  ].filter((line): line is string => line !== null);
  const html = emailLayout({
    title: subject,
    preheader: `Offre : ${SALE_UNLOCK_OFFER_LABEL}`,
    content: [
      emailHeading("Achat Immojudis confirmé"),
      emailParagraph(
        [
          `<strong>${escapeHtml(SALE_UNLOCK_OFFER_LABEL)}</strong>`,
          saleUrl ? `Vente : ${emailLink(saleUrl, "voir la fiche de la vente")}` : null,
          escapeHtml(amount),
          escapeHtml(VAT_EXEMPTION_INVOICE_MENTION),
        ]
          .filter(Boolean)
          .join("<br>"),
      ),
      emailParagraph(escapeHtml(result)),
      emailParagraph(
        `Commande confirmée le : ${escapeHtml(orderedOn)}<br>Référence : ${emailBreakable(checkoutSessionId)}`,
      ),
      emailParagraph(
        `Conditions version ${escapeHtml(accepted.termsVersion)} · Confidentialité version ${escapeHtml(accepted.privacyVersion)}`,
      ),
      emailParagraph(escapeHtml(waiver)),
      links.html,
      emailParagraph(
        `Empreinte SHA-256 des conditions acceptées : ${emailBreakable(accepted.termsSha256)}`,
        { marginBottom: 0 },
      ),
    ].join(""),
    footer: {},
  });
  return { subject, text: lines.join("\n"), html };
}

/**
 * Relance des confirmations pas encore parties. Quota de Resend atteint : le passage s'arrête, et celle qui vient
 * d'être refusée comme les suivantes (`deferredCount`) gardent leurs essais pour le passage suivant.
 * `allSent` : il ne reste aucune confirmation à envoyer.
 */
export async function retryFailedCommercialConfirmations({
  limit = 25,
  now = new Date(),
}: {
  limit?: number;
  now?: Date;
} = {}) {
  const config = resolveTransactionalEmailConfig();
  if (!config.configured) {
    return {
      configured: false,
      candidateCount: 0,
      sentCount: 0,
      failedCount: 0,
      deferredCount: 0,
      allSent: false,
    };
  }

  const candidates = await listRetryableConfirmations(
    Math.min(Math.max(Math.trunc(limit), 1), 100),
    now,
  );
  const gate = openSendGate({ reserve: false });
  let sentCount = 0;
  let deferredCount = 0;
  for (const [index, candidate] of candidates.entries()) {
    const outcome = await sendCommercialConfirmation({ ...candidate, retried: true }, gate);
    if (outcome === "sent") sentCount += 1;
    if (gate.closed) {
      deferredCount = candidates.length - index;
      break;
    }
  }
  return {
    configured: true,
    candidateCount: candidates.length,
    sentCount,
    failedCount: candidates.length - sentCount - deferredCount,
    deferredCount,
    allSent: deferredCount === 0 && (await areAllConfirmationsSent()),
  };
}

function digest(value: string | null): string | null {
  return value ? createHash("sha256").update(value).digest("hex") : null;
}

function formatMoney(amountCents: number, currency: string): string {
  return new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(amountCents / 100);
}

function formatInterval(interval: string | null, count: number | null): string {
  if (!interval) return "";
  const normalizedCount = count && count > 1 ? ` tous les ${count}` : " chaque";
  const label = interval === "month" ? "mois" : interval === "year" ? "an" : interval;
  return `${normalizedCount} ${label}`;
}
