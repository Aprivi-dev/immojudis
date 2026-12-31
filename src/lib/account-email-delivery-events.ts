import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  revokeEmailAlertConsent,
  revokeLaunchOfferEndNotice,
  revokeMarketingEmailsConsent,
  revokeOfferOpeningRequest,
  revokeOnboardingEmail,
  revokeSaleCompletionEmail,
  revokeSaleReminderConsent,
  revokeSaleResultsConsent,
  revokeWeeklyDigestConsent,
} from "@/lib/email-alerts";
import { informationAgentSenderAddress } from "@/lib/information-agent-inbound/delivery-events";
import {
  captureFailure,
  EMAIL_DELIVERY_LOG_EVENTS,
  recordEmailDeliveryEvent,
} from "@/lib/email-delivery-log";
import { ConfigurationError } from "@/lib/api-errors";
import { readVerifiedResendWebhook } from "@/lib/resend-webhook";
import { normalizeEmail } from "@/lib/account";
import type { AlertEmailRevocationSource } from "@/lib/notification-preferences";

/**
 * Rebonds et plaintes des emails envoyés aux comptes (alertes, rappels d'audience, récapitulatif,
 * alertes de résultat), reçus sur `/api/webhooks/resend/account-emails`.
 *
 * Avant, aucun évènement de livraison n'était lu pour ces emails : une adresse qui rebondit
 * définitivement continuait d'être sollicitée, et une plainte pour spam n'arrêtait rien, ce qui abîme
 * la réputation de l'expéditeur (et donc la livraison de tous les emails, factures comprises).
 *
 * - Rebond définitif (`bounce.type` « Permanent ») ou plainte : les consentements email du compte
 *   sont retirés (alertes, rappels d'audience, récapitulatif, alertes de résultat, avis de fin
 *   d'essai, demande d'être prévenu de l'ouverture) et les envois en file d'alerte sont annulés.
 *   L'adresse n'est plus sollicitée tant que la personne ne redonne pas son accord elle-même.
 * - Rebond passager ou indéterminé : ignoré (la boîte était pleine ou le serveur indisponible).
 * - Emails de l'agent d'information (`INFORMATION_AGENT_EMAIL_FROM`) : ignorés ici, l'autre webhook
 *   les traite (registre de contacts, pas comptes).
 *
 * - Tous les évènements de livraison (remis, différé, échec, rebond, plainte) sont ensuite écrits au
 *   journal des envois (`email_send_log`), APRÈS la logique ci-dessus, qui ne le lit jamais. Une panne ou
 *   une lenteur du journal (3 s au plus) ne retarde pas les retraits de consentement : elle remonte après
 *   eux (500), le fournisseur rejoue l'évènement.
 *
 * Les journaux ne portent aucune adresse.
 */

/**
 * Évènements à abonner sur ce webhook dans Resend (l'onglet « Adresses » le vérifie) : rebonds et plaintes,
 * plus les évènements du journal des envois, que ce webhook écrit tous.
 */
export const ACCOUNT_EMAIL_WEBHOOK_EVENTS: readonly string[] = EMAIL_DELIVERY_LOG_EVENTS;

export type AccountEmailDeliveryAction = {
  kind: "bounce_permanent" | "complaint";
  emails: string[];
};

export type AccountEmailWebhookResult = {
  accepted: true;
  ignored?: true;
  kind?: AccountEmailDeliveryAction["kind"];
  /** Comptes dont les consentements ont été retirés. */
  revokedAccounts?: number;
};

/** Adresse nue d'un expéditeur (« Immojudis <alertes@immojudis.com> » donne l'adresse seule). */
function bareAddress(value: string | null | undefined): string {
  const text = value ?? "";
  const match = /<([^<>]+)>/.exec(text);
  return normalizeEmail(match ? match[1] : text);
}

/**
 * Ce que l'évènement demande de faire, ou `null` : rebond passager, email de l'agent d'information,
 * aucun destinataire lisible. Pur, testé sans base.
 */
export function accountEmailActionOf(
  event: { type: string; data?: unknown },
  agentSender: string | null,
): AccountEmailDeliveryAction | null {
  if (event.type !== "email.bounced" && event.type !== "email.complained") return null;
  const data = (event.data ?? {}) as {
    from?: string;
    to?: string[];
    bounce?: { type?: string };
  };
  if (agentSender && bareAddress(data.from) === agentSender) return null;
  const emails = [
    ...new Set((data.to ?? []).map((recipient) => bareAddress(recipient)).filter(Boolean)),
  ];
  if (emails.length === 0) return null;
  if (event.type === "email.complained") return { kind: "complaint", emails };
  const bounceType = typeof data.bounce?.type === "string" ? data.bounce.type : "";
  if (bounceType.trim().toLowerCase() !== "permanent") return null;
  return { kind: "bounce_permanent", emails };
}

/** Voie du retrait notée avec le consentement aux alertes par email, selon l'évènement reçu. */
const REVOCATION_SOURCE = {
  bounce_permanent: "email_bounce",
  complaint: "email_complaint",
} as const satisfies Record<AccountEmailDeliveryAction["kind"], AlertEmailRevocationSource>;

/**
 * Retire tous les consentements email du compte et annule les envois d'alerte en file. Depuis C8
 * (14/11), cela couvre aussi les deux emails qui ne dépendent d'aucune préférence de notification :
 * l'avis de fin d'essai (J+5) et le préavis de fin de l'offre de lancement, par leur liste
 * d'exclusion commune, et l'email d'ouverture de l'offre Analyse, par le retrait de la demande (ses
 * réponses facultatives partent avec elle, comme pour un retrait par le lien du message). Les deux
 * files d'envoi excluent déjà ces comptes, en base. L'email unique de prise en main et celui des ventes débloquées
 * complétées suivent la même règle, chacun par sa propre liste d'exclusion.
 */
export async function revokeAllEmailConsents(
  userId: string,
  kind: AccountEmailDeliveryAction["kind"],
  now = new Date(),
): Promise<void> {
  const results = await Promise.allSettled([
    // Annule aussi les envois d'alerte en file (`cancelQueuedEmailNotifications`).
    revokeEmailAlertConsent({ userId, source: REVOCATION_SOURCE[kind], now }),
    revokeSaleReminderConsent({ userId }),
    revokeWeeklyDigestConsent({ userId }),
    revokeSaleResultsConsent({ userId }),
    revokeMarketingEmailsConsent({ userId }),
    revokeLaunchOfferEndNotice({ userId }),
    revokeOfferOpeningRequest({ userId, now }),
    revokeOnboardingEmail({ userId }),
    revokeSaleCompletionEmail({ userId }),
  ]);
  const failed = results.find((result) => result.status === "rejected");
  // Une erreur remonte : le fournisseur rejoue l'évènement, les retraits sont idempotents.
  if (failed) throw (failed as PromiseRejectedResult).reason;
}

async function findAccountId(email: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.rpc("user_id_for_email", { p_email: email });
  if (error) throw error;
  return typeof data === "string" ? data : null;
}

export async function processAccountEmailDeliveryWebhook({
  request,
  env = process.env,
  findAccount = findAccountId,
  revoke = revokeAllEmailConsents,
  recordDelivery = recordEmailDeliveryEvent,
}: {
  request: Request;
  env?: Readonly<Record<string, string | undefined>>;
  findAccount?: (email: string) => Promise<string | null>;
  revoke?: (userId: string, kind: AccountEmailDeliveryAction["kind"]) => Promise<void>;
  recordDelivery?: (event: { type: string; created_at?: string; data?: unknown }) => Promise<void>;
}): Promise<AccountEmailWebhookResult> {
  const webhookSecret = env.RESEND_ACCOUNT_WEBHOOK_SECRET?.trim();
  if (!webhookSecret)
    throw new ConfigurationError("Configuration du webhook des emails de compte incomplète.");

  const event = await readVerifiedResendWebhook(request, webhookSecret);

  // Le journal passe APRÈS la logique de consentement : une panne ou une lenteur du journal ne la retarde jamais.
  // Son échec remonte quand même (500) pour que le fournisseur rejoue l'évènement, les retraits étant idempotents.
  const finish = async (result: AccountEmailWebhookResult) => {
    const logFailure = await captureFailure(() => recordDelivery(event));
    if (logFailure) throw logFailure.error;
    return result;
  };

  const action = accountEmailActionOf(event, informationAgentSenderAddress(env));
  if (!action) return finish({ accepted: true, ignored: true });

  const accounts = new Set<string>();
  for (const email of action.emails) {
    const userId = await findAccount(email);
    if (userId) accounts.add(userId);
  }
  for (const userId of accounts) await revoke(userId, action.kind);

  console.warn(
    JSON.stringify({
      scope: "account-email-delivery",
      level: "warn",
      event: action.kind,
      recipients: action.emails.length,
      revokedAccounts: accounts.size,
    }),
  );
  return finish({ accepted: true, kind: action.kind, revokedAccounts: accounts.size });
}
