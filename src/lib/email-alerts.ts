import "server-only";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database, Json } from "@/integrations/supabase/types";
import { createHash } from "node:crypto";
import { serverEnv } from "@/lib/env";
import { NotFoundError } from "@/lib/api-errors";
import { emailClickUrl, isEmailClickSaleId } from "@/lib/email-click-token";
import { createUnsubscribeToken } from "@/lib/email-unsubscribe-token";
import { sendTrackedEmail } from "@/lib/send-tracked-email";
import {
  canCreateEmailAlertNotification,
  upsertNotificationPreferences,
  type AlertEmailRevocationSource,
} from "@/lib/notification-preferences";
import { setOfferOpeningNotification } from "@/lib/offer-opening-notification";
import { resolvePlanEntitlements } from "@/lib/entitlements.server";
import { chunks } from "@/lib/chunks";
import { cleanSaleTitle } from "@/lib/sale-title";
import { resolveSiteOrigin } from "@/lib/site-url";
import { systemAuthForUser } from "@/lib/system-auth";
import { errorCode } from "@/lib/log-error-code";
import { asRecord, escapeHtml, numberValue, stringValue } from "@/lib/guards";
import { listPepiteSaleIds, type PepiteIdsClient } from "@/lib/pepite-sale-ids";
import {
  alertReasonLabel,
  PEPITE_ALERT_REASON,
  RENT_YIELD_ALERT_REASON,
} from "@/lib/alert-reasons";
import { EMAIL_COLORS, EMAIL_FONT_STACK } from "@/lib/email-brand";
import {
  emailEyebrow,
  emailLayout,
  emailLink,
  emailNoReplyText,
  emailParagraph,
  emailSaleCard,
} from "@/lib/email-layout";
import {
  PEPITE_EXPLANATION,
  PEPITE_LABEL,
  PEPITE_METHOD_LINK_LABEL,
  PEPITE_METHOD_PATH,
} from "@/lib/pepite-copy";
import {
  ANIL_CURRENT_EDITION,
  RENT_ATTRIBUTION,
  RENT_SOURCE_URL,
  rentSourceDetail,
} from "@/lib/rent-source-notice";
import { stringArrayValue as arrayOfStrings } from "@/lib/guards";
import {
  readAlertSaleStates,
  withCurrentSale,
  type AlertSaleState,
  type CurrentAlertSale,
} from "@/lib/alert-email-sales";
import { alertDateOrPriceMismatch } from "@/lib/alerts";
import { formatDate } from "@/lib/format/dates";
import { formatPrice } from "@/lib/format/numbers";
import { presumedSurfaceNote } from "@/lib/presumed-surface";
import {
  isResendConfigurationRefusal,
  openSendGate,
  resendLimit,
  ResendRejectedError,
  sendFailureDetail,
  type ResendReceipt,
  type SendGate,
} from "@/lib/resend-limits";
import { saleMoment } from "@/lib/sale-listing";
import { saleTimeZone } from "@/lib/sale-timezone";
import { saleDueDate, saleWindow } from "@/lib/sale-window";
import type { UserAlert } from "@/lib/types";

type NotificationRow = Database["public"]["Tables"]["user_alert_notifications"]["Row"];

type ActiveEmailAlertDeliveryConfig = {
  apiKey: string;
  from: string;
  appUrl: string;
};

export type EmailAlertDeliveryConfig = {
  configured: boolean;
  apiKey: string | null;
  from: string | null;
  appUrl: string | null;
  missing: string[];
};

type EmailAlertDeliveryOutcome = {
  notificationId: string;
  status: "sent" | "failed";
  recipient: string | null;
  messageId: string | null;
  detail: string | null;
};

export type EmailAlertDispatchSummary = {
  configured: boolean;
  /** Variables d'environnement manquantes quand l'envoi n'est pas configuré (vide sinon). */
  missing: string[];
  candidateCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  /**
   * Notifications laissées en file, à reprendre le jour même : vente impossible à relire, écriture en échec, ou
   * envois encore trop rapprochés après reprises.
   */
  leftInQueueCount: number;
  /** Comptes non servis, leur file intacte : limite du prestataire, réserve ou temps imparti. */
  deferredAccountCount: number;
  outcomes: EmailAlertDeliveryOutcome[];
};

export type ResendEmailMessage = {
  from: string;
  to: string;
  replyTo?: string | null;
  subject: string;
  html: string;
  text: string;
  unsubscribeUrl?: string | null;
  /** Advertise RFC 8058 one-click unsubscribe (the URL must accept a POST). */
  oneClickUnsubscribe?: boolean;
  /** `Message-ID` du message auquel celui-ci répond (chevrons compris) : même fil dans la messagerie. */
  inReplyTo?: string;
  /** Étiquettes Resend en plus de la catégorie : ASCII (lettres, chiffres, `_`, `-`), 256 au plus, aucune donnée personnelle. */
  tags?: ReadonlyArray<{ name: string; value: string }>;
};

/**
 * Catégorie d'un envoi, transmise à Resend comme étiquette (`tags`) : elle permet de ventiler rebonds et
 * plaintes par type de message avant de lire le seuil de chaque catégorie. Valeurs en ASCII (lettres,
 * chiffres, tirets bas), comme l'exige Resend.
 */
export const EMAIL_CATEGORIES = [
  "alert",
  "reminder",
  "weekly",
  "result",
  "billing",
  "acceptance",
  "opening",
  "launch_offer_end",
  // Email unique de prise en main, le lendemain de l'inscription.
  "onboarding",
  // Une vente débloquée dont la fiche a été complétée.
  "completion",
  "lawyer",
  "agent",
  "operations",
  // Suivi d'une demande de droits (accusé de réception, clôture), envoyé au demandeur.
  "privacy",
] as const;
export type EmailCategory = (typeof EMAIL_CATEGORIES)[number];

export type AlertEmailMessage = ResendEmailMessage & {
  unsubscribeUrl: string;
};

const notificationIdSchema = z.string().guid();

export function resolveEmailAlertDeliveryConfig(
  env: Pick<NodeJS.ProcessEnv, string> = process.env,
): EmailAlertDeliveryConfig {
  const { resendApiKey: apiKey, from } = serverEnv(env).email;
  const appUrl = resolveSiteOrigin(env);
  const missing = [
    ...(!apiKey ? ["RESEND_API_KEY"] : []),
    ...(!from ? ["ALERT_EMAIL_FROM"] : []),
    ...(!appUrl ? ["SITE_URL"] : []),
  ];

  return {
    configured: missing.length === 0,
    apiKey: apiKey ?? null,
    from: from ?? null,
    appUrl,
    missing,
  };
}

/**
 * Configuration d'envoi des messages liés au contrat (facturation, acceptation commerciale) : un
 * expéditeur à part, `TRANSACTIONAL_EMAIL_FROM` (par exemple `compte@immojudis.com`), pour qu'une
 * plainte sur les alertes ne dégrade pas la réputation de l'adresse qui porte aussi ces messages.
 * Absent, le message part de l'expéditeur des alertes, comme avant.
 */
export function resolveTransactionalEmailConfig(
  env: Pick<NodeJS.ProcessEnv, string> = process.env,
): EmailAlertDeliveryConfig {
  const config = resolveEmailAlertDeliveryConfig(env);
  const transactionalFrom = serverEnv(env).email.transactionalFrom;
  if (!transactionalFrom) return config;
  // L'expéditeur des alertes n'est plus requis pour ces messages.
  const missing = config.missing.filter((name) => name !== "ALERT_EMAIL_FROM");
  return { ...config, from: transactionalFrom, missing, configured: missing.length === 0 };
}

/**
 * Configuration d'envoi des emails automatiques « ne pas répondre » (alertes, récapitulatif, rappels, résultats,
 * fin d'essai, ouverture de l'offre, rappel de fin d'essai payant) : l'expéditeur est `NOREPLY_EMAIL_FROM`
 * (par exemple `Immojudis <ne-pas-repondre@immojudis.com>`). Absent, l'expéditeur actuel est conservé (`fallback` :
 * celui des alertes, ou celui de la facturation pour le rappel de fin d'essai payant) : le site fonctionne avant
 * que la variable soit posée. Ces messages n'ont aucun Reply-To (`replyTo: null`) dans tous les cas.
 */
export function resolveNoReplyEmailConfig(
  env: Pick<NodeJS.ProcessEnv, string> = process.env,
  fallback: EmailAlertDeliveryConfig = resolveEmailAlertDeliveryConfig(env),
): EmailAlertDeliveryConfig {
  const noReplyFrom = serverEnv(env).email.noReplyFrom?.trim();
  if (!noReplyFrom) return fallback;
  // L'expéditeur des alertes n'est plus requis pour ces messages.
  const missing = fallback.missing.filter((name) => name !== "ALERT_EMAIL_FROM");
  return { ...fallback, from: noReplyFrom, missing, configured: missing.length === 0 };
}

const MAX_DIGEST_ITEMS = 10;

type SaleFact = { label: string; value: string };

type DigestItem = {
  notificationId: string;
  alertId: string | null;
  alertName: string;
  saleId: string | null;
  title: string;
  location: string;
  reasons: string[];
  /** La vente correspond à une alerte « Seulement les pépites » : une mention en texte, jamais un montant. */
  pepite: boolean;
  discountLine: string | null;
  /** Le critère « rendement » est calculé sur une surface présumée : la mention qui le dit. */
  surfaceNote: string | null;
  /** Dates de la vente, à l'heure de son lieu, sous leur nom : « Audience », « Ouverture », « Clôture »… */
  dates: SaleFact[];
  /** « audience le 12 novembre 2026 », pour l'objet ; `null` sans date connue. */
  subjectDate: string | null;
  /** Échéance de la vente (ms), pour l'ordre de l'email ; `Infinity` sans date connue. */
  dueAt: number;
  /** Starting price (mise à prix), formatted for the email, when known. */
  startingPrice: string | null;
};

/** Mise à prix omise de l'email quand elle n'est pas communiquée (0 compris). */
function formatStartingPrice(value: number | null): string | null {
  return value == null || !Number.isFinite(value) || value <= 0 ? null : formatPrice(value);
}

/**
 * Dates d'une vente d'après son instantané : la clôture d'une vente ouverte sur plusieurs jours, avec son
 * ouverture si elle est à venir ; sinon l'audience au tribunal, ou la date de vente ailleurs.
 */
function saleDates(
  snapshotSale: Record<string, unknown>,
  now: Date,
): Pick<DigestItem, "dates" | "subjectDate" | "dueAt"> {
  const venueType = stringValue(snapshotSale.saleVenueType);
  const sale = {
    sale_date: stringValue(snapshotSale.saleDate),
    sale_venue_type: venueType,
    sale_procedure: asRecord(snapshotSale.saleProcedure),
  };
  const { date, closing } = saleDueDate(sale);
  const timeZone = saleTimeZone(sale);
  const day = formatDate(date, null, timeZone);
  if (!day) return { dates: [], subjectDate: null, dueAt: Infinity };
  const [label, subject] = closing
    ? ["Clôture", "clôture"]
    : venueType === "tribunal"
      ? ["Audience", "audience"]
      : ["Date de vente", "vente"];
  const opensAt = closing ? saleWindow(sale)?.opens_at : undefined;
  const opening = opensAt && Date.parse(opensAt) > now.getTime() ? opensAt : null;
  return {
    dates: [
      ...(opening ? [{ label: "Ouverture", value: saleMoment(opening, timeZone) }] : []),
      { label, value: saleMoment(date, timeZone) },
    ],
    subjectDate: `${subject} le ${day}`,
    dueAt: Date.parse(date ?? ""),
  };
}

/** Dates et mise à prix connues de la vente, dans l'ordre où l'email les écrit. */
function saleFacts(item: Pick<DigestItem, "dates" | "startingPrice">): SaleFact[] {
  return [
    ...item.dates,
    ...(item.startingPrice ? [{ label: "Mise à prix", value: item.startingPrice }] : []),
  ];
}

/** « Audience : 12 novembre 2026 à 14 h 00 · Mise à prix : 95 000 € », ou `null` si rien n'est connu. */
function saleFactsLine(item: Pick<DigestItem, "dates" | "startingPrice">): string | null {
  return (
    saleFacts(item)
      .map(({ label, value }) => `${label} : ${value}`)
      .join(" · ") || null
  );
}

export async function dispatchQueuedEmailAlertNotifications({
  notifications,
  now = new Date(),
  env = process.env,
  fetchImpl = fetch,
  gate = openSendGate({ reserve: true }),
  deadline = Infinity,
}: {
  /** Les comptes sont servis dans l'ordre où ils apparaissent ici. */
  notifications: NotificationRow[];
  now?: Date;
  env?: Pick<NodeJS.ProcessEnv, string>;
  fetchImpl?: typeof fetch;
  /** Partagé entre les lots d'un même passage. */
  gate?: SendGate;
  /** Horodatage (ms) après lequel aucun compte n'est commencé. */
  deadline?: number;
}): Promise<EmailAlertDispatchSummary> {
  const config = resolveNoReplyEmailConfig(env);
  if (!config.configured || !config.apiKey || !config.from || !config.appUrl) {
    return {
      configured: false,
      missing: config.missing,
      candidateCount: notifications.length,
      sentCount: 0,
      failedCount: 0,
      skippedCount: notifications.length,
      leftInQueueCount: 0,
      deferredAccountCount: 0,
      outcomes: [],
    };
  }

  const activeConfig: ActiveEmailAlertDeliveryConfig = {
    apiKey: config.apiKey,
    from: config.from,
    appUrl: config.appUrl,
  };

  // One email per user and run, however many sales matched.
  const byUser = new Map<string, NotificationRow[]>();
  for (const notification of notifications) {
    byUser.set(notification.user_id, [...(byUser.get(notification.user_id) ?? []), notification]);
  }

  const saleStates = await readAlertSaleStates(
    notifications.map((notification) => notification.sale_id),
    now,
  );

  const outcomes: EmailAlertDeliveryOutcome[] = [];
  let skippedCount = 0;
  let leftInQueueCount = 0;
  let deferredAccountCount = 0;
  for (const [userId, userNotifications] of byUser) {
    if (gate.closed || Date.now() > deadline) {
      deferredAccountCount += 1;
      continue;
    }
    // Un seul email par compte : tant qu'une de ses ventes est illisible, toute sa file attend.
    if (userNotifications.some(({ sale_id }) => saleStates.get(sale_id)?.kind === "unread")) {
      leftInQueueCount += userNotifications.length;
      continue;
    }
    try {
      const result = await deliverEmailAlertDigest({
        userId,
        notifications: userNotifications,
        saleStates,
        config: activeConfig,
        now,
        fetchImpl,
        env,
        gate,
      });
      skippedCount += result.skipped;
      outcomes.push(...result.outcomes);
    } catch (error) {
      if (gate.refused(error) === "quota") {
        deferredAccountCount += 1;
        continue;
      }
      // L'échec d'un compte n'arrête pas les suivants : le passage le signale à la fin.
      leftInQueueCount += userNotifications.length;
      logDeliveryFailure("account_left_in_queue", error);
    }
  }

  return {
    configured: true,
    missing: [],
    candidateCount: notifications.length,
    sentCount: outcomes.filter((outcome) => outcome.status === "sent").length,
    failedCount: outcomes.filter((outcome) => outcome.status === "failed").length,
    skippedCount,
    leftInQueueCount,
    deferredAccountCount,
    outcomes,
  };
}

/**
 * Retire le consentement aux alertes par email (lien de désinscription global, rebond ou plainte), en
 * notant la voie du retrait. La date du retrait est posée par la base (voir
 * `upsertNotificationPreferences`) ; la source du consentement retiré n'est pas réécrite.
 */
export async function revokeEmailAlertConsent({
  userId,
  source,
  now = new Date(),
}: {
  userId: string;
  source: AlertEmailRevocationSource;
  now?: Date;
}): Promise<void> {
  await upsertNotificationPreferences({
    user_id: userId,
    alert_email_enabled: false,
    alert_email_revocation_source: source,
  });
  await cancelQueuedEmailNotifications({ userId, now, reason: "unsubscribed" });
}

/*
 * Retraits par le lien signé de chaque email : chacun ne touche que son consentement, et la date du
 * retrait est posée par la base (voir `upsertNotificationPreferences`).
 */

/** Rappels d'audience et avertissements graves (portée « reminders »). */
export async function revokeSaleReminderConsent({ userId }: { userId: string }): Promise<void> {
  await upsertNotificationPreferences({ user_id: userId, sale_reminders_enabled: false });
}

/** Récapitulatif hebdomadaire « Ma semaine » (portée « weekly-digest »). */
export async function revokeWeeklyDigestConsent({ userId }: { userId: string }): Promise<void> {
  await upsertNotificationPreferences({ user_id: userId, weekly_digest_enabled: false });
}

/** Alerte de résultat ou de remise en vente (portée « sale-results »). */
export async function revokeSaleResultsConsent({ userId }: { userId: string }): Promise<void> {
  await upsertNotificationPreferences({ user_id: userId, sale_results_enabled: false });
}

/**
 * Emails de nouveautés et d'offres (portée « marketing-emails »). Toujours possible, même quand
 * `MARKETING_EMAILS_MODE` vaut `off`.
 */
export async function revokeMarketingEmailsConsent({ userId }: { userId: string }): Promise<void> {
  await upsertNotificationPreferences({ user_id: userId, marketing_emails_enabled: false });
}

/**
 * Retire la demande d'être prévenu de l'ouverture de l'offre Analyse (désinscription par le lien
 * signé de l'email d'ouverture, portée « offer-opening »). Même écriture que le bouton de /offres :
 * la demande est retirée avec ses réponses facultatives, la preuve du consentement reste.
 */
export async function revokeOfferOpeningRequest({
  userId,
  now = new Date(),
}: {
  userId: string;
  now?: Date;
}): Promise<void> {
  await setOfferOpeningNotification({
    auth: { userId },
    admin: supabaseAdmin,
    input: { enabled: false },
    now,
  });
}

/**
 * Désinscription du préavis de fin de l'offre de lancement (lien du message) : le compte entre dans la
 * liste d'exclusion et n'est plus jamais dans la file d'envoi, pour aucune date. Rien d'autre ne change.
 */
export async function revokeLaunchOfferEndNotice({ userId }: { userId: string }): Promise<void> {
  const { error } = await supabaseAdmin
    .from("launch_offer_end_notice_optouts")
    .upsert({ user_id: userId }, { onConflict: "user_id", ignoreDuplicates: true });
  if (error) throw error;
}

/**
 * Opposition à l'email unique de prise en main (lien du message, portée « onboarding-email ») : le
 * compte entre dans la liste d'exclusion et n'est plus jamais dans la file d'envoi. Toujours possible,
 * même quand `ONBOARDING_EMAIL_MODE` vaut `off`. Rien d'autre ne change.
 */
export async function revokeOnboardingEmail({ userId }: { userId: string }): Promise<void> {
  const { error } = await supabaseAdmin
    .from("onboarding_email_optouts")
    .upsert({ user_id: userId }, { onConflict: "user_id", ignoreDuplicates: true });
  if (error) throw error;
}

/** Opposition à l'email « vente débloquée complétée », possible même quand son envoi est éteint. Rien d'autre ne change. */
export async function revokeSaleCompletionEmail({ userId }: { userId: string }): Promise<void> {
  const { error } = await supabaseAdmin
    .from("sale_completion_email_optouts")
    .upsert({ user_id: userId }, { onConflict: "user_id", ignoreDuplicates: true });
  if (error) throw error;
}

/** Pause a single alert (per-alert unsubscribe); other alerts keep running. */
export async function deactivateAlertForUser({
  userId,
  alertId,
  now = new Date(),
}: {
  userId: string;
  alertId: string;
  now?: Date;
}): Promise<void> {
  const { error } = await supabaseAdmin
    .from("user_alerts")
    .update({ is_active: false })
    .eq("id", alertId)
    .eq("user_id", userId);
  if (error) throw error;
  await cancelQueuedEmailNotifications({ userId, alertId, now, reason: "alert_paused" });
}

/** Legacy links carried a notification id; they now only resolve to a user. */
export async function unsubscribeEmailAlertsByNotificationId({
  notificationId,
  now = new Date(),
}: {
  notificationId: string;
  now?: Date;
}): Promise<void> {
  const parsedNotificationId = notificationIdSchema.parse(notificationId);
  const { data: notification, error: notificationError } = await supabaseAdmin
    .from("user_alert_notifications")
    .select("id,user_id,delivery_channel")
    .eq("id", parsedNotificationId)
    .eq("delivery_channel", "email")
    .maybeSingle();

  if (notificationError) throw notificationError;
  if (!notification) throw new NotFoundError("Lien de désinscription invalide ou expiré.");
  return revokeEmailAlertConsent({ userId: notification.user_id, source: "unsubscribe_link", now });
}

async function cancelQueuedEmailNotifications({
  userId,
  alertId,
  now,
  reason,
}: {
  userId: string;
  alertId?: string;
  now: Date;
  reason: string;
}) {
  const at = now.toISOString();
  let query = supabaseAdmin
    .from("user_alert_notifications")
    .update({ delivery_status: "cancelled", updated_at: at })
    .eq("user_id", userId)
    .eq("delivery_channel", "email")
    .eq("delivery_status", "queued");
  if (alertId) query = query.eq("alert_id", alertId);
  const { error } = await query;
  if (error) {
    // Avec le code de la base : c'est tout ce que les journaux gardent d'une erreur.
    throw Object.assign(
      new Error(`Cancelling queued alert emails failed (${reason})`, { cause: error }),
      { code: error.code },
    );
  }
}

/**
 * Mention de l'email : le texte validé et relu par le juridique le 26/10/2026, mot pour mot (`PEPITE_EXPLANATION`),
 * en texte comme en HTML. Jamais un montant (la page de la vente porte le détail, selon le droit du compte).
 */
const PEPITE_EMAIL_LINE = PEPITE_EXPLANATION;

function digestItemFromNotification(notification: NotificationRow, now: Date): DigestItem {
  const snapshot = asRecord(notification.notification_snapshot);
  const alert = asRecord(snapshot.alert);
  const sale = asRecord(snapshot.sale);
  const match = asRecord(snapshot.match);
  const city = stringValue(sale.city);
  const department = stringValue(sale.department);
  const marketDiscountPct = numberValue(match.marketDiscountPct);
  return {
    notificationId: notification.id,
    alertId: stringValue(alert.id) ?? notification.alert_id ?? null,
    alertName: stringValue(alert.name) ?? "Alerte Immojudis",
    saleId: stringValue(sale.id) ?? notification.sale_id ?? null,
    title: cleanSaleTitle(stringValue(sale.title)) ?? "Vente judiciaire",
    location: [city, department].filter(Boolean).join(" · "),
    // « pépite » n'est pas un critère comme les autres : il a sa mention (sans montant) et son lien.
    reasons: arrayOfStrings(match.reasons)
      .filter((reason) => reason !== PEPITE_ALERT_REASON)
      .slice(0, 4)
      .map(alertReasonLabel),
    pepite: arrayOfStrings(match.reasons).includes(PEPITE_ALERT_REASON),
    // Le rendement est calculé sur la surface de la vente (`alertMatchesSale`) : présumée, on le dit.
    surfaceNote: arrayOfStrings(match.reasons).includes(RENT_YIELD_ALERT_REASON)
      ? presumedSurfaceNote({
          kind: stringValue(sale.surfaceKind),
          value: numberValue(sale.surfaceM2),
        })
      : null,
    discountLine:
      marketDiscountPct == null
        ? null
        : `Mise à prix inférieure d’environ ${Math.round(marketDiscountPct)}\u00a0% à la référence DVF (indicatif : hors frais, travaux et occupation).`,
    ...saleDates(sale, now),
    startingPrice: formatStartingPrice(numberValue(sale.startingPriceEur)),
  };
}

/**
 * Build the single digest email of a user. Unsubscribe links are signed
 * tokens and the global one is also the RFC 8058 one-click target.
 */
export function buildAlertDigestMessage({
  userId,
  notifications,
  recipientEmail,
  from,
  appUrl,
  now = new Date(),
  env,
  alertActivatedAt,
  audience = "analyse",
}: {
  userId: string;
  notifications: Array<
    Pick<NotificationRow, "id" | "notification_snapshot"> &
      Partial<Pick<NotificationRow, "alert_id" | "sale_id">>
  >;
  recipientEmail: string;
  from: string;
  appUrl: string;
  now?: Date;
  env?: Pick<NodeJS.ProcessEnv, string>;
  /** Date d'activation de chaque alerte (identifiant → ISO), pour la raison de réception du pied. */
  alertActivatedAt?: ReadonlyMap<string, string | null>;
  /**
   * Un compte Découverte ne lit pas la liste des notifications (`alerts.advanced`) : « … et N autres »
   * le mène au catalogue public, pas à `/alertes`.
   */
  audience?: "analyse" | "discovery";
}): AlertEmailMessage {
  // La plus proche d'abord : la coupe à dix ne cache que les ventes les plus lointaines, ou sans date.
  const allItems = notifications
    .map((notification) => digestItemFromNotification(notification as NotificationRow, now))
    .sort((a, b) => (a.dueAt === b.dueAt ? 0 : a.dueAt - b.dueAt));
  const items = allItems.slice(0, MAX_DIGEST_ITEMS);
  const hiddenCount = allItems.length - items.length;
  const tokenUrl = (scope?: { alertId: string }) =>
    `${appUrl}/api/notification-preferences/unsubscribe?token=${encodeURIComponent(
      createUnsubscribeToken({
        userId,
        scope: scope ? { kind: "alert", alertId: scope.alertId } : { kind: "alerts" },
        now,
        env,
      }),
    )}`;
  const unsubscribeUrl = tokenUrl();
  const alertsUrl = `${appUrl}/alertes`;

  const groups = new Map<
    string,
    { alertId: string | null; alertName: string; items: DigestItem[] }
  >();
  for (const item of items) {
    const key = item.alertId ?? item.alertName;
    const group = groups.get(key) ?? {
      alertId: item.alertId,
      alertName: item.alertName,
      items: [],
    };
    group.items.push(item);
    groups.set(key, group);
  }

  const subject =
    allItems.length === 1
      ? `Alerte Immojudis — ${items[0].title}${items[0].location ? ` (${items[0].location})` : ""}${
          items[0].subjectDate ? `, ${items[0].subjectDate}` : ""
        }`
      : `Alerte Immojudis — ${allItems.length} ventes correspondent à vos alertes`;

  // Lien suivi (point 65) : redirection signée qui mesure le clic pour ce compte, puis mène à la
  // fiche de la vente. Sans identifiant de vente valide, le lien reste direct.
  const saleUrl = (item: DigestItem) =>
    isEmailClickSaleId(item.saleId)
      ? emailClickUrl({
          appUrl,
          userId,
          kind: "alert",
          target: "sale",
          saleId: item.saleId,
          now,
          env,
        })
      : `${appUrl}/sales/${encodeURIComponent(item.saleId ?? "")}`;
  const disclaimer =
    "Les données et estimations Immojudis sont indicatives. Elles ne constituent ni une expertise, ni un conseil juridique ou financier, ni une promesse de gain.";

  // Une alerte qui filtre sur le rendement cite le loyer de la carte de l'ANIL : sa mention (Licence Ouverte 2.0)
  // et le lien vers la source figurent au pied de l'email.
  const rentNotice = items.some((item) => item.reasons.includes(RENT_YIELD_ALERT_REASON))
    ? `${RENT_ATTRIBUTION} ${rentSourceDetail({ source: "anil_commune", ...ANIL_CURRENT_EDITION }) ?? ""}`.trim()
    : null;

  const intro =
    allItems.length === 1
      ? "Une vente correspond à l’une de vos alertes Immojudis :"
      : "Voici les ventes qui correspondent à vos alertes Immojudis :";
  const textLines: string[] = ["Bonjour,", "", intro, ""];
  for (const group of groups.values()) {
    textLines.push(group.alertName, "");
    for (const item of group.items) {
      textLines.push(`- ${item.title}${item.location ? ` - ${item.location}` : ""}`);
      const facts = saleFactsLine(item);
      if (facts) textLines.push(`  ${facts}`);
      if (item.discountLine) textLines.push(`  ${item.discountLine}`);
      if (item.pepite) {
        textLines.push(
          `  ${PEPITE_LABEL} : ${PEPITE_EMAIL_LINE} ${PEPITE_METHOD_LINK_LABEL} ${appUrl}${PEPITE_METHOD_PATH}`,
        );
      }
      if (item.reasons.length) textLines.push(`  Critères détectés : ${item.reasons.join(", ")}`);
      if (item.surfaceNote) textLines.push(`  ${item.surfaceNote}`);
      textLines.push(`  Consulter l'annonce : ${saleUrl(item)}`);
    }
    if (group.alertId) {
      textLines.push("", `Désactiver cette alerte : ${tokenUrl({ alertId: group.alertId })}`);
    }
    textLines.push("");
  }
  const hiddenUrl = audience === "discovery" ? `${appUrl}/sales` : alertsUrl;
  const hiddenLabel = `… et ${hiddenCount} autre${hiddenCount > 1 ? "s" : ""} vente${hiddenCount > 1 ? "s" : ""}${
    audience === "discovery" ? " correspondent à vos alertes (catalogue)" : ""
  }`;
  if (hiddenCount > 0) {
    textLines.push(`${hiddenLabel} : ${hiddenUrl}`, "");
  }
  const receptionReason = receptionReasonLine([...groups.values()], alertActivatedAt);
  textLines.push(disclaimer);
  if (rentNotice) textLines.push("", rentNotice, `Source : ${RENT_SOURCE_URL}`);
  textLines.push(
    "",
    receptionReason,
    `Se désinscrire de tous les emails d'alerte : ${unsubscribeUrl}`,
    `Gérer mes alertes : ${alertsUrl}`,
    "",
    emailNoReplyText(),
  );

  return {
    from,
    to: recipientEmail,
    // Message automatique : aucune adresse de réponse.
    replyTo: null,
    subject,
    text: textLines.join("\n"),
    html: buildAlertDigestHtml({
      groups: [...groups.values()].map((group) => ({
        ...group,
        deactivateUrl: group.alertId ? tokenUrl({ alertId: group.alertId }) : null,
        items: group.items.map((item) => ({ ...item, url: saleUrl(item) })),
      })),
      hiddenCount,
      hiddenLink: { url: hiddenUrl, label: hiddenLabel },
      title: subject,
      preheader:
        allItems.length === 1
          ? (saleFactsLine(items[0]) ?? intro)
          : "Les ventes qui correspondent à vos alertes, avec leur date et leur mise à prix.",
      receptionReason,
      alertsUrl,
      methodUrl: `${appUrl}${PEPITE_METHOD_PATH}`,
      unsubscribeUrl,
      disclaimer,
      rentNotice,
      intro,
    }),
    unsubscribeUrl,
    oneClickUnsubscribe: true,
  };
}

/** La notification porte la mention « pépite » dans les motifs de sa correspondance. */
function mentionsPepite(notification: Pick<NotificationRow, "notification_snapshot">) {
  return arrayOfStrings(
    asRecord(asRecord(notification.notification_snapshot).match).reasons,
  ).includes(PEPITE_ALERT_REASON);
}

/**
 * Retire la mention « pépite » d'un résumé dont la vente n'est plus une pépite publiable (arrêt d'urgence, sortie de
 * la liste, mode repassé en `shadow`) : le résumé a été écrit quand l'alerte a été évaluée, l'email part plus tard.
 * La vérification relit la liste publique avec le rôle de service (`list_public_pepite_sale_ids`) ; une liste
 * illisible retire la mention (on n'affirme rien qu'on n'a pas pu vérifier). Une notification sans mention n'est pas
 * touchée et ne déclenche aucune lecture.
 */
async function withCurrentPepiteMentions<T extends Pick<NotificationRow, "notification_snapshot">>(
  notifications: T[],
): Promise<T[]> {
  const mentions = (notification: T) => mentionsPepite(notification);
  if (!notifications.some(mentions)) return notifications;
  let current: ReadonlySet<string>;
  try {
    current = new Set(
      await listPepiteSaleIds({ rpc: (fn) => supabaseAdmin.rpc(fn) } as PepiteIdsClient),
    );
  } catch {
    current = new Set();
  }
  return notifications.map((notification) => {
    if (!mentions(notification)) return notification;
    const snapshot = asRecord(notification.notification_snapshot);
    const saleId = stringValue(asRecord(snapshot.sale).id)?.toLowerCase();
    if (saleId && current.has(saleId)) return notification;
    const match = asRecord(snapshot.match);
    return {
      ...notification,
      notification_snapshot: {
        ...snapshot,
        match: {
          ...match,
          reasons: arrayOfStrings(match.reasons).filter((reason) => reason !== PEPITE_ALERT_REASON),
        },
      },
    };
  });
}

/**
 * Marquage des notifications d'un récapitulatif, par lots en parallèle : un récapitulatif reprend toute la file
 * d'un compte (plusieurs centaines de ventes pour une alerte qui couvre le catalogue), et le passage dure 300 s au
 * plus. Chaque écriture reste conditionnelle à l'état `queued`.
 */
const MARK_BATCH_SIZE = 20;

async function forEachInBatches<T>(items: T[], task: (item: T) => Promise<unknown>): Promise<void> {
  const failures: unknown[] = [];
  for (let start = 0; start < items.length; start += MARK_BATCH_SIZE) {
    const results = await Promise.allSettled(items.slice(start, start + MARK_BATCH_SIZE).map(task));
    for (const result of results) if (result.status === "rejected") failures.push(result.reason);
  }
  // Après toutes les autres : une vente déjà envoyée et restée en file partirait une seconde fois.
  if (failures.length) throw failures[0];
}

/**
 * Âge maximal d'un email d'alerte en file : au-delà, il est annulé plutôt qu'envoyé. Six jours laissent passer une
 * coupure ou plusieurs jours de limite d'envoi ; chaque vente est de toute façon relue juste avant de partir.
 */
const MAX_EMAIL_ALERT_AGE_MS = 6 * 24 * 60 * 60 * 1000;

function isTooOldForEmail(notification: { scheduled_for?: string | null }, now: Date): boolean {
  const scheduledAt = Date.parse(notification.scheduled_for ?? "");
  return Number.isFinite(scheduledAt) && now.getTime() - scheduledAt > MAX_EMAIL_ALERT_AGE_MS;
}

/** Ni compte, ni adresse, ni message d'erreur, qui peut citer l'adresse : le code suffit. */
function logDeliveryFailure(outcome: string, error: unknown): void {
  console.error(
    JSON.stringify({
      scope: "alert-notifications",
      level: "error",
      outcome,
      code: errorCode(error),
    }),
  );
}

async function deliverEmailAlertDigest({
  userId,
  notifications,
  saleStates,
  config,
  now,
  fetchImpl,
  env,
  gate,
}: {
  userId: string;
  notifications: NotificationRow[];
  /** État du jour de chaque vente (`readAlertSaleStates`), aucune n'étant illisible. */
  saleStates: ReadonlyMap<string, AlertSaleState>;
  config: ActiveEmailAlertDeliveryConfig;
  now: Date;
  fetchImpl: typeof fetch;
  env: Pick<NodeJS.ProcessEnv, string>;
  gate: SendGate;
}): Promise<{ outcomes: EmailAlertDeliveryOutcome[]; skipped: number }> {
  // The consent and the plan are checked again right before sending: the user
  // may have unsubscribed or lost the subscription since the match was queued.
  const eligibility = await readEmailEligibility(userId);
  if (!eligibility.eligible) {
    await cancelQueuedEmailNotifications({ userId, now, reason: eligibility.reason });
    return { outcomes: [], skipped: notifications.length };
  }

  const activeAlerts = await readActiveAlerts(userId);
  const sendable: NotificationRow[] = [];
  const unavailable: NotificationRow[] = [];
  const stale: NotificationRow[] = [];
  for (const notification of notifications) {
    const state = saleStates.get(notification.sale_id);
    const alert = activeAlerts.get(notification.alert_id);
    // A free account only receives the discovery digest; matches queued while it
    // still had Analyse are not sent once the plan has ended.
    const allowed =
      eligibility.audience === "analyse" || notificationAudience(notification) === "discovery";
    if (!alert || !allowed) {
      stale.push(notification);
    } else if (
      state?.kind !== "current" ||
      alertDateOrPriceMismatch(alert, dayValues(state.sale))
    ) {
      unavailable.push(notification);
    } else if (isTooOldForEmail(notification, now)) {
      stale.push(notification);
    } else {
      sendable.push({
        ...notification,
        notification_snapshot: withCurrentSale(
          notification.notification_snapshot,
          state.sale,
        ) as Json,
      });
    }
  }
  await forEachInBatches(stale, (notification) =>
    markEmailNotificationCancelled({ notification, now }),
  );
  await deleteQueuedEmails(unavailable);
  const skipped = stale.length + unavailable.length;
  if (!sendable.length) return { outcomes: [], skipped };

  const failedOutcomes = (detail: string, recipient: string | null) => ({
    skipped,
    outcomes: sendable.map((notification) => ({
      notificationId: notification.id,
      status: "failed" as const,
      recipient,
      messageId: null,
      detail,
    })),
  });
  const failAll = async (detail: string, recipient: string | null) => {
    await forEachInBatches(sendable, (notification) =>
      markEmailNotificationFailed({ notification, now, detail, recipient }),
    );
    return failedOutcomes(detail, recipient);
  };

  const recipient = await readUserEmail(userId);
  if (!recipient) {
    return failAll("Aucune adresse email confirmée disponible pour cet utilisateur.", null);
  }

  // Les motifs du résumé d'origine peuvent citer « pépite » pour une vente qui ne l'est plus à l'envoi : le journal
  // garde ce que le message a réellement dit (`pepiteMentioned`), pas ce que le résumé contenait.
  const current = await withCurrentPepiteMentions(sendable);
  const mentioned = new Set(current.filter(mentionsPepite).map((notification) => notification.id));
  const message = buildAlertDigestMessage({
    userId,
    notifications: current,
    recipientEmail: recipient,
    from: config.from,
    appUrl: config.appUrl,
    now,
    env,
    alertActivatedAt: new Map([...activeAlerts].map(([id, alert]) => [id, alert.created_at])),
    audience: eligibility.audience,
  });
  const digestKey = createHash("sha256")
    .update(
      sendable
        .map((notification) => notification.id)
        .sort()
        .join(","),
    )
    .digest("hex")
    .slice(0, 24);

  try {
    const sendResult = await sendTrackedEmail({
      apiKey: config.apiKey,
      message,
      idempotencyKey: `immojudis-alert-digest-${userId}-${digestKey}`,
      fetchImpl,
      category: "alert",
      templateKey: "alert",
      userId,
    });
    gate.accepted(sendResult);
    await forEachInBatches(current, (notification) =>
      markEmailNotificationSent({
        notification,
        now,
        recipient,
        messageId: sendResult.id,
        pepiteMentioned: mentioned.has(notification.id),
      }),
    );
    return {
      skipped,
      outcomes: sendable.map((notification) => ({
        notificationId: notification.id,
        status: "sent" as const,
        recipient,
        messageId: sendResult.id,
        detail: null,
      })),
    };
  } catch (error) {
    // Limite atteinte : rien n'est écrit, l'appelant laisse toute la file du compte.
    if (resendLimit(error)) throw error;
    const detail = sendFailureDetail(error, "Envoi email impossible.");
    if (isResendConfigurationRefusal(error)) {
      // L'envoi compte comme un échec du passage, mais l'alerte reste en file. Un refus propre au message ou à
      // l'adresse, lui, est définitif : le retenter ferait échouer chaque passage pour un seul compte.
      logDeliveryFailure("refused_left_in_queue", error);
      return failedOutcomes(detail, recipient);
    }
    return failAll(detail, recipient);
  }
}

async function readEmailEligibility(
  userId: string,
): Promise<
  { eligible: true; audience: "analyse" | "discovery" } | { eligible: false; reason: string }
> {
  const { data, error } = await supabaseAdmin
    .from("user_notification_preferences")
    .select("alert_email_enabled,alert_email_consented_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (
    !canCreateEmailAlertNotification({
      alertEmailEnabled: data?.alert_email_enabled ?? false,
      alertEmailConsentedAt: data?.alert_email_consented_at ?? null,
    })
  ) {
    return { eligible: false, reason: "consent_revoked" };
  }
  const plan = await resolvePlanEntitlements(await systemAuthForUser(userId));
  return { eligible: true, audience: plan.hasAnalysisAccess ? "analyse" : "discovery" };
}

function notificationAudience(notification: { notification_snapshot?: unknown }): string | null {
  const snapshot = notification.notification_snapshot;
  return snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
    ? String((snapshot as Record<string, unknown>).audience ?? "") || null
    : null;
}

/** Une vente du jour, telle que la règle de l'alerte la lit. */
function dayValues(sale: CurrentAlertSale) {
  return { sale_date: sale.saleDate, starting_price_eur: sale.startingPriceEur };
}

type ActiveAlert = Pick<UserAlert, "id" | "created_at" | "max_price_eur" | "advanced_criteria">;

/**
 * Les alertes actives du compte : leur date d'activation (création), pour la raison de réception du pied, et
 * les critères que la date et la mise à prix du jour peuvent ne plus remplir.
 */
async function readActiveAlerts(userId: string): Promise<Map<string, ActiveAlert>> {
  const { data, error } = await supabaseAdmin
    .from("user_alerts")
    .select("id, created_at, max_price_eur, advanced_criteria")
    .eq("user_id", userId)
    .eq("is_active", true);
  if (error) throw error;
  return new Map(((data ?? []) as ActiveAlert[]).map((alert) => [alert.id, alert]));
}

/**
 * Retire de la file les emails de ventes à ne pas annoncer aujourd'hui (`AlertSaleState`, critères du jour). Une
 * ligne annulée interdirait pour toujours d'annoncer la vente ; sans ligne, l'évaluation des alertes en recrée
 * une quand la vente est réécrite et correspond de nouveau. La notification dans l'application n'est pas touchée.
 */
async function deleteQueuedEmails(notifications: NotificationRow[]) {
  for (const ids of chunks(notifications.map(({ id }) => id))) {
    const { error } = await supabaseAdmin
      .from("user_alert_notifications")
      .delete()
      .in("id", ids)
      .eq("delivery_channel", "email")
      .eq("delivery_status", "queued");
    if (error) throw error;
  }
}

async function markEmailNotificationCancelled({
  notification,
  now,
}: {
  notification: NotificationRow;
  now: Date;
}) {
  const { error } = await supabaseAdmin
    .from("user_alert_notifications")
    .update({ delivery_status: "cancelled", updated_at: now.toISOString() })
    .eq("id", notification.id)
    .eq("delivery_channel", "email")
    .eq("delivery_status", "queued");
  if (error) throw error;
}

const REPLY_TO_PATTERN = /^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]{2,}$/;

/**
 * Adresse de réponse des emails envoyés aux comptes (alertes, récapitulatifs, rappels, résultats,
 * mises en relation, ouverture de l'offre) : `EMAIL_REPLY_TO`, à défaut l'adresse de contact publiée
 * (`NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`). Sans elle, une réponse partait vers l'expéditeur technique
 * (« alertes@ »), qu'aucune personne ne lit. `null` si aucune adresse valide n'est configurée.
 */
export function resolveReplyTo(env: Pick<NodeJS.ProcessEnv, string> = process.env): string | null {
  for (const value of [env.EMAIL_REPLY_TO, env.NEXT_PUBLIC_LEGAL_CONTACT_EMAIL]) {
    const address = value?.trim();
    if (address && REPLY_TO_PATTERN.test(address)) return address;
  }
  return null;
}

/** Attentes avant de renvoyer un email refusé pour envois trop rapprochés : deux reprises, pas plus. */
const RATE_LIMIT_RETRY_DELAYS_MS = [500, 1_500];

export async function sendResendEmail({
  apiKey,
  message,
  idempotencyKey,
  fetchImpl,
  category,
}: {
  apiKey: string;
  message: ResendEmailMessage;
  idempotencyKey: string;
  fetchImpl: typeof fetch;
  /** Type de message : étiquette Resend `category`, obligatoire sur chaque envoi. */
  category: EmailCategory;
}): Promise<ResendReceipt> {
  const payload: Record<string, unknown> = {
    from: message.from,
    to: [message.to],
    subject: message.subject,
    html: message.html,
    text: message.text,
    tags: [{ name: "category", value: category }, ...(message.tags ?? [])],
  };
  // `replyTo` absent : l'adresse de réponse du site ; `null` : volontairement aucune.
  const replyTo = message.replyTo === undefined ? resolveReplyTo() : message.replyTo;
  if (replyTo) payload.reply_to = replyTo;
  const headers = {
    ...(message.unsubscribeUrl
      ? {
          "List-Unsubscribe": `<${message.unsubscribeUrl}>`,
          ...(message.oneClickUnsubscribe
            ? { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
            : {}),
        }
      : {}),
    ...(message.inReplyTo
      ? { "In-Reply-To": message.inReplyTo, References: message.inReplyTo }
      : {}),
  };
  if (Object.keys(headers).length) payload.headers = headers;

  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        "idempotency-key": idempotencyKey,
      },
      body: JSON.stringify(payload),
      // Without a deadline a stalled call outlives the route and leaves the caller in « sending ».
      // A retry stays safe: the idempotency key makes Resend return the first delivery.
      signal: AbortSignal.timeout(15_000),
    });
    const body = await readResendBody(response);
    if (response.ok) return { id: body.id ?? null, dailySendCount: readDailySendCount(response) };

    const refusal = new ResendRejectedError(response.status, body.error, body.name);
    if (refusal.limit !== "rate" || attempt >= RATE_LIMIT_RETRY_DELAYS_MS.length) throw refusal;
    await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_RETRY_DELAYS_MS[attempt]));
  }
}

/** Emails déjà envoyés dans la journée : en-tête présent sur l'offre gratuite de Resend seulement. */
function readDailySendCount(response: Response): number | null {
  const count = Number.parseInt(response.headers.get("x-resend-daily-quota") ?? "", 10);
  return Number.isFinite(count) ? count : null;
}

/**
 * L'adresse email du compte, ou `null` quand il n'en a pas OU qu'elle n'est pas confirmée
 * (`email_confirmed_at`) : on n'écrit jamais (alertes comme rappels d'audience) à une adresse que
 * personne n'a prouvé lire.
 */
export async function readUserEmail(userId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
  if (error) throw error;
  if (!data.user?.email_confirmed_at) return null;
  const email = data.user.email?.trim();
  return email || null;
}

async function markEmailNotificationSent({
  notification,
  now,
  recipient,
  messageId,
  pepiteMentioned,
}: {
  notification: NotificationRow;
  now: Date;
  recipient: string;
  messageId: string | null;
  /** Le message envoyé portait la mention « pépite » pour cette vente (après relecture de la liste publique). */
  pepiteMentioned: boolean;
}) {
  const sentAt = now.toISOString();
  const { error } = await supabaseAdmin
    .from("user_alert_notifications")
    .update({
      delivery_status: "sent",
      sent_at: sentAt,
      updated_at: sentAt,
      notification_snapshot: withEmailDeliverySnapshot(notification.notification_snapshot, {
        status: "sent",
        provider: "resend",
        messageId,
        recipient,
        sentAt,
        pepiteMentioned,
      }),
    })
    .eq("id", notification.id)
    .eq("delivery_channel", "email")
    .eq("delivery_status", "queued");

  if (error) throw error;
}

async function markEmailNotificationFailed({
  notification,
  now,
  detail,
  recipient,
}: {
  notification: NotificationRow;
  now: Date;
  detail: string;
  recipient: string | null;
}) {
  const failedAt = now.toISOString();
  const { error } = await supabaseAdmin
    .from("user_alert_notifications")
    .update({
      delivery_status: "failed",
      updated_at: failedAt,
      notification_snapshot: withEmailDeliverySnapshot(notification.notification_snapshot, {
        status: "failed",
        provider: "resend",
        recipient,
        failedAt,
        error: detail,
      }),
    })
    .eq("id", notification.id)
    .eq("delivery_channel", "email")
    .eq("delivery_status", "queued");

  if (error) throw error;
}

function withEmailDeliverySnapshot(snapshot: Json, delivery: Record<string, unknown>): Json {
  return {
    ...asRecord(snapshot),
    emailDelivery: delivery,
  } as Json;
}

async function readResendBody(
  response: Response,
): Promise<{ id?: string; error?: string; name?: string }> {
  const text = await response.text();
  if (!text.trim()) return {};

  try {
    const data = JSON.parse(text) as Record<"id" | "error" | "message" | "name", unknown>;
    return {
      id: typeof data.id === "string" ? data.id : undefined,
      name: typeof data.name === "string" ? data.name : undefined,
      error:
        typeof data.error === "string"
          ? data.error
          : typeof data.message === "string"
            ? data.message
            : undefined,
    };
  } catch {
    return { error: text.slice(0, 280) };
  }
}

/**
 * Pourquoi cet email arrive : le nom de chaque alerte du message et sa date d'activation. Sans date
 * connue, le nom seul.
 */
function receptionReasonLine(
  groups: Array<{ alertId: string | null; alertName: string }>,
  activatedAt?: ReadonlyMap<string, string | null>,
): string {
  const label = (group: { alertId: string | null; alertName: string }, joiner: string) => {
    const date = formatDate(group.alertId ? (activatedAt?.get(group.alertId) ?? null) : null, null);
    return `« ${group.alertName} »${date ? ` (${joiner} ${date})` : ""}`;
  };
  if (groups.length === 1) {
    const date = formatDate(
      groups[0].alertId ? (activatedAt?.get(groups[0].alertId) ?? null) : null,
      null,
    );
    return `Vous recevez ce message parce que vous avez activé l’alerte « ${groups[0].alertName} »${date ? ` le ${date}` : ""}.`;
  }
  return `Vous recevez ce message parce que vous avez activé les alertes ${groups
    .map((group) => label(group, "le"))
    .join(", ")}.`;
}

function buildAlertDigestHtml({
  groups,
  hiddenCount,
  hiddenLink,
  title,
  preheader,
  receptionReason,
  alertsUrl,
  methodUrl,
  unsubscribeUrl,
  disclaimer,
  rentNotice,
  intro,
}: {
  groups: Array<{
    alertName: string;
    deactivateUrl: string | null;
    items: Array<DigestItem & { url: string }>;
  }>;
  hiddenCount: number;
  /** Lien « … et N autres » : la liste des alertes, ou le catalogue pour un compte Découverte. */
  hiddenLink: { url: string; label: string };
  /** Contenu de la balise `<title>` (l'objet du message). */
  title: string;
  /** Texte d'aperçu affiché par la messagerie après l'objet, masqué dans le message. */
  preheader: string;
  /** Pourquoi le message est reçu (nom et date d'activation de l'alerte). */
  receptionReason: string;
  alertsUrl: string;
  /** Page « Comment repérons-nous les pépites ? », liée à la mention « Pépite ». */
  methodUrl: string;
  unsubscribeUrl: string;
  disclaimer: string;
  /** Mention de la carte des loyers de l'ANIL, quand une alerte du message filtre sur le rendement. */
  rentNotice: string | null;
  intro: string;
}): string {
  const noteStyle = `margin:0 0 8px;font-family:${EMAIL_FONT_STACK};font-size:15px;line-height:22px;color:${EMAIL_COLORS.inkStrong};`;
  const sections = groups
    .map((group) => {
      const cards = group.items
        .map((item) => {
          const reasons = item.reasons
            .map(
              (reason) => `<li class="ej-body" style="margin:0 0 4px;">${escapeHtml(reason)}</li>`,
            )
            .join("");
          const notes = [
            item.discountLine
              ? emailParagraph(escapeHtml(item.discountLine), {
                  size: "fact",
                  weight: 700,
                  tone: "navy",
                  marginBottom: 8,
                })
              : "",
            item.pepite
              ? emailParagraph(
                  `<strong>${escapeHtml(PEPITE_LABEL)}</strong> : ${escapeHtml(PEPITE_EMAIL_LINE)} ${emailLink(methodUrl, escapeHtml(PEPITE_METHOD_LINK_LABEL))}`,
                  { size: "fact", tone: "navy", marginBottom: 8 },
                )
              : "",
            reasons
              ? `<ul class="ej-body" style="${noteStyle}margin-bottom:12px;padding-left:18px;">${reasons}</ul>`
              : "",
            item.surfaceNote
              ? emailParagraph(escapeHtml(item.surfaceNote), {
                  size: "caption",
                  tone: "muted",
                  marginBottom: 12,
                })
              : "",
          ].join("");
          return emailSaleCard({
            title: item.title,
            location: item.location,
            facts: saleFacts(item),
            notesHtml: notes,
            action: { href: item.url, text: "Voir l’annonce" },
          });
        })
        .join("");
      return `${emailEyebrow(group.alertName, { marginBottom: 4 })}${cards}${
        group.deactivateUrl
          ? emailParagraph(emailLink(group.deactivateUrl, "Désactiver cette alerte"), {
              size: "caption",
              marginBottom: 20,
            })
          : ""
      }`;
    })
    .join("");

  const content = [
    emailParagraph("Bonjour,", { marginBottom: 8 }),
    emailParagraph(escapeHtml(intro), { marginBottom: 20 }),
    sections,
    hiddenCount > 0
      ? emailParagraph(emailLink(hiddenLink.url, escapeHtml(hiddenLink.label)), {
          marginBottom: 16,
        })
      : "",
    emailParagraph(escapeHtml(disclaimer), { tone: "muted", size: "caption", marginBottom: 8 }),
    rentNotice
      ? emailParagraph(
          `${escapeHtml(rentNotice)} ${emailLink(RENT_SOURCE_URL, "Source : data.gouv.fr")}`,
          { tone: "muted", size: "caption", marginBottom: 0 },
        )
      : "",
  ].join("");

  return emailLayout({
    title,
    preheader,
    content,
    footer: {
      noReply: true,
      reason: receptionReason,
      links: [
        { text: "Gérer mes alertes", href: alertsUrl },
        { text: "Se désinscrire des alertes email", href: unsubscribeUrl },
      ],
    },
  });
}
