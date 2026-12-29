import "server-only";
import { z } from "zod";
import { UUID_PATTERN } from "@/lib/uuid";
import { ConfigurationError, PublicApiError } from "@/lib/api-errors";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import {
  dispatchQueuedEmailAlertNotifications,
  resolveEmailAlertDeliveryConfig,
} from "@/lib/email-alerts";
import { alertNotificationsMode, type EmailFeatureMode } from "@/lib/email-feature-mode";
import { emailAlertConsentEnabled } from "@/lib/notification-preferences";
import { assertFeatureEntitlement } from "@/lib/entitlements.server";
import { openSendGate } from "@/lib/resend-limits";
import { cleanSaleTitle } from "@/lib/sale-title";
import type { UserAlert } from "@/lib/types";
import { asRecord, numberValue, stringValue } from "@/lib/guards";
import { stringArrayValue as arrayOfStrings } from "@/lib/guards";
import { asJson } from "@/lib/supabase-json";

type NotificationRow = Database["public"]["Tables"]["user_alert_notifications"]["Row"];
type NotificationInsert = Database["public"]["Tables"]["user_alert_notifications"]["Insert"];
type NotificationUpdate = Database["public"]["Tables"]["user_alert_notifications"]["Update"];

export type AlertNotificationKind = NotificationRow["notification_kind"];
type AlertNotificationDeliveryStatus = NotificationRow["delivery_status"];

export type AlertNotificationMatchInput = {
  id: string | null;
  alertId: string;
  alertName: string;
  saleId: string;
  saleTitle: string | null;
  city: string | null;
  department: string | null;
  startingPriceEur: number | null;
  saleDate: string | null;
  /** Surface de la vente et sa nature (`getSaleSurface`) : présumée, l'e-mail le dit à côté du rendement. */
  surfaceM2: number | null;
  surfaceKind: string | null;
  reasons: string[];
  marketDiscountPct: number | null;
  matchedAt: string;
};

export type AlertNotificationSummary = {
  id: string;
  alertId: string;
  matchId: string;
  saleId: string;
  alertName: string;
  saleTitle: string | null;
  city: string | null;
  department: string | null;
  reasons: string[];
  marketDiscountPct: number | null;
  notificationKind: AlertNotificationKind;
  deliveryChannel: NotificationRow["delivery_channel"];
  deliveryStatus: AlertNotificationDeliveryStatus;
  scheduledFor: string;
  sentAt: string | null;
  readAt: string | null;
  dismissedAt: string | null;
  createdAt: string;
};

export type AlertNotificationListResponse = {
  notifications: AlertNotificationSummary[];
};

export type AlertNotificationCreateResult = {
  notificationCount: number;
};

export type AlertNotificationDispatchResult = {
  ok: true;
  startedAt: string;
  finishedAt: string;
  candidateCount: number;
  dispatchedCount: number;
  notifications: AlertNotificationSummary[];
  emailCandidateCount: number;
  emailDispatchedCount: number;
  emailFailedCount: number;
  emailSkippedCount: number;
  /** E-mails laissés en file, à reprendre le jour même (`EmailAlertDispatchSummary.leftInQueueCount`). */
  emailLeftInQueueCount: number;
  /** Comptes reportés, leur file intacte : limite du prestataire, réserve ou temps imparti. */
  emailDeferredAccountCount: number;
  /**
   * Le temps imparti a manqué : le rattrapage du jour doit passer malgré ce succès (`runMonitoredCron`). Faux quand
   * la limite d'envoi est atteinte : rien ne repartirait avant le lendemain.
   */
  catchUpNeeded: boolean;
  emailProviderConfigured: boolean;
  /** Variables d'environnement manquantes quand l'envoi d'e-mails n'est pas configuré. */
  emailMissingConfig: string[];
  /** Interrupteur `ALERT_NOTIFICATIONS_MODE` appliqué à ce passage. */
  emailMode: EmailFeatureMode;
};

/** Part d'e-mails tentés en échec à partir de laquelle le passage est déclaré en échec. */
const EMAIL_FAILURE_RATE_THRESHOLD = 0.2;

/**
 * Un passage dont les e-mails ne sont pas partis ne compte pas comme un succès : sinon la
 * supervision (`cron.stale`) ne voit rien et les alertes e-mail restent en file sans bruit. Échoue
 * quand au moins un e-mail est dû et que l'envoi n'est pas configuré (Resend, expéditeur, adresse du
 * site), quand 20 % au moins des e-mails tentés ont échoué, ou quand des e-mails attendent en file
 * après une lecture ou une écriture en échec, ou des envois trop rapprochés. Des comptes reportés
 * (`emailDeferredAccountCount`) ne sont pas un échec. Les notifications dans l'application ont déjà été publiées : le rattrapage ne reprend que les e-mails encore en file.
 */
export function assertAlertNotificationDispatchComplete(
  result: Pick<
    AlertNotificationDispatchResult,
    | "emailCandidateCount"
    | "emailDispatchedCount"
    | "emailFailedCount"
    | "emailLeftInQueueCount"
    | "emailProviderConfigured"
    | "emailMissingConfig"
  >,
): void {
  if (result.emailCandidateCount <= 0) return;
  if (!result.emailProviderConfigured) {
    const missing = result.emailMissingConfig.length
      ? ` (variable(s) manquante(s) : ${result.emailMissingConfig.join(", ")})`
      : "";
    throw new ConfigurationError(
      `Alertes e-mail : ${result.emailCandidateCount} envoi(s) dû(s) mais l'envoi d'e-mails n'est pas configuré${missing}.`,
    );
  }
  // Les e-mails tentés seulement : ceux qu'une vente close ou reportée retire de la file ne sont pas des envois.
  const attempted = result.emailDispatchedCount + result.emailFailedCount;
  if (attempted > 0 && result.emailFailedCount / attempted >= EMAIL_FAILURE_RATE_THRESHOLD) {
    throw new Error(
      `Alertes e-mail : ${result.emailFailedCount} envoi(s) en échec sur ${attempted} tenté(s) (seuil ${EMAIL_FAILURE_RATE_THRESHOLD * 100} %).`,
    );
  }
  if (result.emailLeftInQueueCount > 0) {
    throw new Error(
      `Alertes e-mail : ${result.emailLeftInQueueCount} envoi(s) laissé(s) en file : lecture ou écriture en échec, ou envois trop rapprochés.`,
    );
  }
}

export type DispatchableAlertNotification = Pick<
  NotificationRow,
  "id" | "delivery_channel" | "delivery_status" | "scheduled_for"
>;

const DEFAULT_ALERT_NOTIFICATION_DISPATCH_LIMIT = 200;
const MAX_ALERT_NOTIFICATION_DISPATCH_LIMIT = 1_000;

export async function listAlertNotifications({
  auth,
  limit = 50,
  includeDismissed = false,
  includeQueued = false,
}: {
  auth: SupabaseAuthContext;
  limit?: number;
  includeDismissed?: boolean;
  includeQueued?: boolean;
}): Promise<AlertNotificationListResponse> {
  await assertFeatureEntitlement(
    auth,
    "alerts.advanced",
    "Notifications d'alertes réservées à l’offre Analyse.",
  );

  let query = auth.supabase
    .from("user_alert_notifications")
    .select("*")
    .eq("user_id", auth.userId)
    .eq("delivery_channel", "in_app")
    .order("scheduled_for", { ascending: false })
    .limit(clampLimit(limit, 200));

  if (!includeDismissed) query = query.is("dismissed_at", null);
  if (!includeQueued) query = query.eq("delivery_status", "sent");

  const { data, error } = await query;
  if (error) throw error;

  return {
    notifications: (data ?? []).map(notificationRowToSummary),
  };
}

export async function createAlertNotificationsForMatches({
  auth,
  matches,
  alerts,
  now = new Date(),
  discovery = false,
  unavailableSaleIds,
}: {
  auth: SupabaseAuthContext;
  matches: AlertNotificationMatchInput[];
  alerts: Pick<UserAlert, "id" | "alert_frequency">[];
  now?: Date;
  discovery?: boolean;
  /** Ventes sans email à préparer (`readUnavailableSaleIds`) : seule la notification dans l'application est créée. */
  unavailableSaleIds?: ReadonlySet<string>;
}): Promise<AlertNotificationCreateResult> {
  // Free accounts get their single alert by email too, as a weekly digest.
  const includeEmail = await emailAlertConsentEnabled(auth);
  const rows = buildAlertNotificationRows({
    userId: auth.userId,
    matches,
    alerts,
    now,
    includeEmail,
    discovery,
  }).filter((row) => row.delivery_channel !== "email" || !unavailableSaleIds?.has(row.sale_id));

  if (!rows.length) return { notificationCount: 0 };

  const { data, error } = await supabaseAdmin
    .from("user_alert_notifications")
    .upsert(rows, {
      onConflict: "user_id,match_id,notification_kind,delivery_channel",
      ignoreDuplicates: true,
    })
    .select("id");

  if (error) throw error;
  return { notificationCount: data?.length ?? 0 };
}

/**
 * Enregistre, au statut « cancelled », les notifications des correspondances que la base silencieuse a tues
 * (`alert-matches.ts`, changement de loyers de référence). La clé d'unicité (compte, correspondance, genre, canal)
 * bloque alors toute création ultérieure : sans ces lignes, la même vente relue au passage suivant (le pipeline
 * réécrit `updated_at`) retrouverait une correspondance sans notification et la notifierait. Les deux canaux sont
 * couverts, consentement aux e-mails ou non, puisque le consentement peut être donné plus tard. Une ligne annulée
 * n'est ni envoyée ni affichée (seul « sent » s'affiche, seul « queued » part). Jamais d'écrasement : une
 * notification déjà créée pour la correspondance reste telle quelle.
 */
export async function suppressAlertNotificationsForMatches({
  auth,
  matches,
  alerts,
  now = new Date(),
  discovery = false,
}: {
  auth: SupabaseAuthContext;
  matches: AlertNotificationMatchInput[];
  alerts: Pick<UserAlert, "id" | "alert_frequency">[];
  now?: Date;
  discovery?: boolean;
}): Promise<{ suppressedCount: number }> {
  const rows = buildAlertNotificationRows({
    userId: auth.userId,
    matches,
    alerts,
    now,
    includeEmail: true,
    discovery,
  }).map((row) => ({ ...row, delivery_status: "cancelled" as const }));
  if (!rows.length) return { suppressedCount: 0 };

  const { data, error } = await supabaseAdmin
    .from("user_alert_notifications")
    .upsert(rows, {
      onConflict: "user_id,match_id,notification_kind,delivery_channel",
      ignoreDuplicates: true,
    })
    .select("id");

  if (error) throw error;
  return { suppressedCount: data?.length ?? 0 };
}

const ALERT_NOTIFICATION_ACTIONS = ["read", "unread", "dismiss", "restore"] as const;
export type AlertNotificationAction = (typeof ALERT_NOTIFICATION_ACTIONS)[number];

/** Corps de `PATCH /api/alerts/notifications` : une action hors de la liste est refusée, jamais devinée. */
export const alertNotificationUpdateSchema = z.object({
  notificationId: z.string().regex(UUID_PATTERN),
  action: z.enum(ALERT_NOTIFICATION_ACTIONS),
});

export async function updateAlertNotificationState({
  auth,
  notificationId,
  action,
}: {
  auth: SupabaseAuthContext;
  notificationId: string;
  action: AlertNotificationAction;
}): Promise<{ notification: AlertNotificationSummary }> {
  await assertFeatureEntitlement(
    auth,
    "alerts.advanced",
    "Notifications d'alertes réservées à l’offre Analyse.",
  );

  const now = new Date().toISOString();
  let patch: { read_at: string | null } | { dismissed_at: string | null };
  switch (action) {
    case "read":
      patch = { read_at: now };
      break;
    case "unread":
      patch = { read_at: null };
      break;
    case "dismiss":
      patch = { dismissed_at: now };
      break;
    case "restore":
      patch = { dismissed_at: null };
      break;
    default:
      // Défense en profondeur : l'appelant valide déjà l'action ; une valeur inconnue ne touche à rien.
      throw new PublicApiError("Action de notification invalide.", 400);
  }

  const { data, error } = await auth.supabase
    .from("user_alert_notifications")
    .update({
      ...patch,
      updated_at: now,
    })
    .eq("id", notificationId)
    .eq("user_id", auth.userId)
    .select("*")
    .maybeSingle();

  if (error) throw error;
  // Notification inconnue ou d'un autre compte : 404, pas une erreur du serveur.
  if (!data) throw new PublicApiError("Notification introuvable.", 404);
  return { notification: notificationRowToSummary(data) };
}

/** Les administrateurs (peu nombreux) : borne de lecture pour la file d'emails du mode `internal`. */
const MAX_INTERNAL_ADMIN_USER_IDS = 200;

async function readAllAdminUserIds(): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from("user_profiles")
    .select("user_id")
    .eq("user_role", "admin")
    .limit(MAX_INTERNAL_ADMIN_USER_IDS);
  if (error) throw error;
  return (data ?? []).map((row) => row.user_id);
}

/** PostgREST rend au plus 1 000 lignes par requête : la file d'emails est lue par pages. */
const EMAIL_QUEUE_PAGE_SIZE = 1_000;
/** Comptes dont la file et les ventes sont relues ensemble, juste avant leur envoi. */
const EMAIL_ACCOUNTS_PER_BATCH = 20;
/** Garde-fou de durée (chaque notification envoyée est marquée) : le reste de la file part au passage suivant. */
const MAX_EMAIL_ROWS_PER_ACCOUNT = 5_000;
/** Pages de notifications dans l'application publiées par passage. */
const MAX_IN_APP_PAGES_PER_RUN = 10;

/**
 * Publie les notifications dues : celles de l'application par pages, et un seul email par compte qui reprend
 * TOUTE sa file d'emails échus (décision du 03/11/2026). Avant, une fenêtre de 200 lignes partagée entre les deux
 * canaux ne prenait qu'une partie de la file d'un compte dont l'alerte couvre presque tout le catalogue : il
 * recevait un email par jour pendant plus d'une semaine, et les autres comptes attendaient derrière lui.
 */
export async function dispatchDueAlertNotifications({
  now = new Date(),
  limit = DEFAULT_ALERT_NOTIFICATION_DISPATCH_LIMIT,
  emailMode = alertNotificationsMode(),
  deadline = Infinity,
}: {
  now?: Date;
  limit?: number;
  emailMode?: EmailFeatureMode;
  /** Horodatage (ms) après lequel aucun compte n'est commencé : la suite part au rattrapage du jour. */
  deadline?: number;
} = {}): Promise<AlertNotificationDispatchResult> {
  const startedAt = new Date().toISOString();
  const dueAt = now.toISOString();
  const pageSize = clampLimit(limit, MAX_ALERT_NOTIFICATION_DISPATCH_LIMIT);

  const inApp = await dispatchDueInAppNotifications({ now, dueAt, pageSize });
  const emails = await dispatchDueEmails({ now, dueAt, emailMode, deadline });
  const notifications = inApp.dispatched.map(notificationRowToSummary);
  return {
    ok: true,
    startedAt,
    finishedAt: new Date().toISOString(),
    candidateCount: inApp.candidateCount + emails.emailCandidateCount,
    dispatchedCount: notifications.length,
    notifications,
    ...emails,
    emailMode,
  };
}

function dueQueuedNotifications(
  columns: string,
  channel: NotificationRow["delivery_channel"],
  dueAt: string,
) {
  return supabaseAdmin
    .from("user_alert_notifications")
    .select(columns)
    .eq("delivery_channel", channel)
    .eq("delivery_status", "queued")
    .lte("scheduled_for", dueAt);
}

async function dispatchDueInAppNotifications({
  now,
  dueAt,
  pageSize,
}: {
  now: Date;
  dueAt: string;
  pageSize: number;
}): Promise<{ candidateCount: number; dispatched: NotificationRow[] }> {
  const dispatched: NotificationRow[] = [];
  let candidateCount = 0;
  for (let page = 0; page < MAX_IN_APP_PAGES_PER_RUN; page += 1) {
    const { data, error } = await dueQueuedNotifications("*", "in_app", dueAt)
      .order("scheduled_for", { ascending: true })
      .limit(pageSize);
    if (error) throw error;
    const rows = (data ?? []) as unknown as NotificationRow[];
    candidateCount += rows.length;
    const dueIds = selectDueAlertNotificationIds({ notifications: rows, now, limit: pageSize });
    if (!dueIds.length) break;
    const { data: updated, error: updateError } = await supabaseAdmin
      .from("user_alert_notifications")
      .update(buildAlertNotificationDispatchPatch(now))
      .in("id", dueIds)
      .eq("delivery_channel", "in_app")
      .eq("delivery_status", "queued")
      .lte("scheduled_for", dueAt)
      .select("*");
    if (updateError) throw updateError;
    dispatched.push(...(updated ?? []));
    // Page incomplète : la file est vide. Rien de publié : un autre passage l'a fait, on ne boucle pas.
    if (rows.length < pageSize || !updated?.length) break;
  }
  return { candidateCount, dispatched };
}

/**
 * Un email par compte, par lots, jusqu'à la fin de la file, à la limite d'envoi du prestataire ou à l'échéance. Emails
 * coupés (`off`) : leur file n'est pas lue, le passage reste vert et rien n'est envoyé. En mode `internal`, seuls
 * les administrateurs sont lus : les emails des autres comptes, laissés en file, ne prennent aucune place.
 */
async function dispatchDueEmails({
  now,
  dueAt,
  emailMode,
  deadline,
}: {
  now: Date;
  dueAt: string;
  emailMode: EmailFeatureMode;
  deadline: number;
}) {
  const { configured, missing } = resolveEmailAlertDeliveryConfig();
  const totals = {
    emailCandidateCount: 0,
    emailDispatchedCount: 0,
    emailFailedCount: 0,
    emailSkippedCount: 0,
    emailLeftInQueueCount: 0,
    emailDeferredAccountCount: 0,
    catchUpNeeded: false,
    emailProviderConfigured: configured,
    emailMissingConfig: missing,
  };
  if (emailMode === "off") return totals;

  const accounts = await readDueEmailAccounts({
    dueAt,
    restrictTo: emailMode === "internal" ? await readAllAdminUserIds() : null,
  });
  const gate = openSendGate({ reserve: true });
  let served = 0;
  while (served < accounts.length && !gate.closed && Date.now() <= deadline) {
    const batch = accounts.slice(served, served + EMAIL_ACCOUNTS_PER_BATCH);
    const queues = await Promise.all(batch.map((userId) => readAccountEmailQueue(userId, dueAt)));
    const sent = await dispatchQueuedEmailAlertNotifications({
      notifications: queues.flat(),
      now,
      gate,
      deadline,
    });
    served += batch.length;
    totals.emailCandidateCount += sent.candidateCount;
    totals.emailDispatchedCount += sent.sentCount;
    totals.emailFailedCount += sent.failedCount;
    totals.emailSkippedCount += sent.skippedCount;
    totals.emailLeftInQueueCount += sent.leftInQueueCount;
    totals.emailDeferredAccountCount += sent.deferredAccountCount;
    // Envoi non configuré : un lot suffit pour le dire, le passage échoue.
    if (!sent.configured) return totals;
  }
  totals.emailDeferredAccountCount += accounts.length - served;
  totals.catchUpNeeded = totals.emailDeferredAccountCount > 0 && !gate.closed;
  return totals;
}

/** Toute la file d'emails échus d'un compte. */
async function readAccountEmailQueue(userId: string, dueAt: string): Promise<NotificationRow[]> {
  const rows: NotificationRow[] = [];
  while (rows.length < MAX_EMAIL_ROWS_PER_ACCOUNT) {
    const { data, error } = await dueQueuedNotifications("*", "email", dueAt)
      .eq("user_id", userId)
      .order("id", { ascending: true })
      .range(rows.length, rows.length + EMAIL_QUEUE_PAGE_SIZE - 1);
    if (error) throw error;
    const page = (data ?? []) as unknown as NotificationRow[];
    rows.push(...page);
    if (page.length < EMAIL_QUEUE_PAGE_SIZE) break;
  }
  return rows;
}

/**
 * Tous les comptes qui ont au moins un email échu, dans l'ordre d'envoi : les comptes Analyse, puis ceux dont
 * l'alerte attend depuis le plus longtemps. L'ordre décide de qui est servi quand la limite d'envoi ou le temps manque.
 */
async function readDueEmailAccounts({
  dueAt,
  restrictTo,
}: {
  dueAt: string;
  restrictTo: string[] | null;
}): Promise<string[]> {
  if (restrictTo && !restrictTo.length) return [];
  type DueRow = Pick<NotificationRow, "user_id" | "scheduled_for"> & { audience: string | null };
  const accounts = new Map<string, { discovery: boolean; oldest: number }>();
  let lastUserId: string | undefined;
  for (;;) {
    let query = dueQueuedNotifications(
      "user_id,scheduled_for,audience:notification_snapshot->>audience",
      "email",
      dueAt,
    );
    if (restrictTo) query = query.in("user_id", restrictTo);
    // Page pleine : on reprend au compte suivant, sans lire la suite d'une très longue file.
    if (lastUserId) query = query.gt("user_id", lastUserId);
    const { data, error } = await query
      .order("user_id", { ascending: true })
      .order("scheduled_for", { ascending: true })
      .limit(EMAIL_QUEUE_PAGE_SIZE);
    if (error) throw error;
    const page = (data ?? []) as unknown as DueRow[];
    for (const row of page) {
      const known = accounts.get(row.user_id);
      accounts.set(row.user_id, {
        discovery: row.audience === "discovery" && (known?.discovery ?? true),
        oldest: known?.oldest ?? Date.parse(row.scheduled_for),
      });
    }
    if (page.length < EMAIL_QUEUE_PAGE_SIZE) break;
    lastUserId = page.at(-1)?.user_id;
  }
  return [...accounts]
    .sort(([, a], [, b]) => Number(a.discovery) - Number(b.discovery) || a.oldest - b.oldest)
    .map(([userId]) => userId);
}

export function buildAlertNotificationRows({
  userId,
  matches,
  alerts,
  now = new Date(),
  includeEmail = false,
  discovery = false,
}: {
  userId: string;
  matches: AlertNotificationMatchInput[];
  alerts: Pick<UserAlert, "id" | "alert_frequency">[];
  now?: Date;
  includeEmail?: boolean;
  discovery?: boolean;
}): NotificationInsert[] {
  const frequencyByAlert = new Map(alerts.map((alert) => [alert.id, alert.alert_frequency]));

  return matches
    .filter((match) => match.id)
    .flatMap((match) => {
      // Un compte Découverte n'a que le récapitulatif hebdomadaire (du lundi), quelle que soit la
      // fréquence enregistrée : une alerte quotidienne créée pendant l'essai ne l'envoie jamais chaque jour.
      const frequency = discovery ? "weekly" : (frequencyByAlert.get(match.alertId) ?? "daily");
      const notificationKind = notificationKindForFrequency(frequency);
      const scheduledFor = scheduledForFrequency(frequency, now);
      const snapshot = asJson({
        ...buildNotificationSnapshot({
          match: discovery
            ? {
                ...match,
                saleTitle: "Vente immobilière",
                marketDiscountPct: null,
                reasons: ["Critères publics correspondants"],
              }
            : match,
          frequency,
        }),
        audience: discovery ? "discovery" : "analyse",
      });
      const inAppRow: NotificationInsert = {
        user_id: userId,
        alert_id: match.alertId,
        match_id: match.id as string,
        sale_id: match.saleId,
        notification_kind: notificationKind,
        delivery_channel: "in_app",
        delivery_status: "queued",
        scheduled_for: scheduledFor,
        sent_at: null,
        notification_snapshot: snapshot,
      };

      if (!includeEmail) return [inAppRow];

      return [
        inAppRow,
        {
          user_id: userId,
          alert_id: match.alertId,
          match_id: match.id as string,
          sale_id: match.saleId,
          notification_kind: notificationKind,
          delivery_channel: "email",
          delivery_status: "queued",
          scheduled_for: scheduledFor,
          sent_at: null,
          notification_snapshot: snapshot,
        },
      ];
    });
}

export function selectDueAlertNotificationIds({
  notifications,
  now = new Date(),
  limit = DEFAULT_ALERT_NOTIFICATION_DISPATCH_LIMIT,
}: {
  notifications: DispatchableAlertNotification[];
  now?: Date;
  limit?: number;
}): string[] {
  const dueAt = now.getTime();
  return notifications
    .filter((notification) => {
      const scheduledAt = Date.parse(notification.scheduled_for);
      return (
        notification.delivery_channel === "in_app" &&
        notification.delivery_status === "queued" &&
        Number.isFinite(scheduledAt) &&
        scheduledAt <= dueAt
      );
    })
    .sort((left, right) => Date.parse(left.scheduled_for) - Date.parse(right.scheduled_for))
    .slice(0, clampLimit(limit, MAX_ALERT_NOTIFICATION_DISPATCH_LIMIT))
    .map((notification) => notification.id);
}

export function buildAlertNotificationDispatchPatch(now = new Date()): NotificationUpdate {
  const sentAt = now.toISOString();
  return {
    delivery_status: "sent",
    sent_at: sentAt,
    updated_at: sentAt,
  };
}

export function notificationKindForFrequency(
  frequency: UserAlert["alert_frequency"],
): AlertNotificationKind {
  // "instant" was never delivered in real time: it is folded into the daily digest.
  if (frequency === "weekly") return "weekly_digest";
  return "daily_digest";
}

/** Heure d'envoi des récapitulatifs d'alertes (UTC) : le passage `alert-notifications` de 07:30 les trouve échus. */
const ALERT_DIGEST_HOUR_UTC = 7;

/**
 * Moment où une notification d'alerte devient échue : 07:00 UTC. Une correspondance détectée avant
 * 07:00 UTC (passage `smart-alerts` de 06:15, dont l'heure réelle est celle passée par
 * `alert-matches.ts`) est programmée le jour même, donc envoyée à 07:30 ; une détectée après
 * (rattrapage de 08:15) l'est le lendemain. Avant, tout partait le lendemain : une vente détectée à
 * 06:15 n'était annoncée que 25 heures plus tard. Le récapitulatif hebdomadaire suit la même règle
 * sur le lundi.
 */
export function scheduledForFrequency(
  frequency: UserAlert["alert_frequency"],
  now = new Date(),
): string {
  const scheduled = new Date(now);
  const beforeDigestHour = scheduled.getUTCHours() < ALERT_DIGEST_HOUR_UTC;
  if (frequency === "weekly") {
    const day = scheduled.getUTCDay();
    const daysUntilMonday = beforeDigestHour && day === 1 ? 0 : (8 - day) % 7 || 7;
    scheduled.setUTCDate(scheduled.getUTCDate() + daysUntilMonday);
  } else if (!beforeDigestHour) {
    scheduled.setUTCDate(scheduled.getUTCDate() + 1);
  }
  scheduled.setUTCHours(ALERT_DIGEST_HOUR_UTC, 0, 0, 0);
  return scheduled.toISOString();
}

function buildNotificationSnapshot({
  match,
  frequency,
}: {
  match: AlertNotificationMatchInput;
  frequency: UserAlert["alert_frequency"];
}) {
  return {
    alert: {
      id: match.alertId,
      name: match.alertName,
      frequency,
    },
    sale: {
      id: match.saleId,
      title: cleanSaleTitle(match.saleTitle),
      city: match.city,
      department: match.department,
      startingPriceEur: match.startingPriceEur,
      saleDate: match.saleDate,
      surfaceM2: match.surfaceM2,
      surfaceKind: match.surfaceKind,
    },
    match: {
      id: match.id,
      reasons: match.reasons,
      marketDiscountPct: match.marketDiscountPct,
      matchedAt: match.matchedAt,
    },
  };
}

function notificationRowToSummary(row: NotificationRow): AlertNotificationSummary {
  const snapshot = asRecord(row.notification_snapshot);
  const alert = asRecord(snapshot.alert);
  const sale = asRecord(snapshot.sale);
  const match = asRecord(snapshot.match);

  return {
    id: row.id,
    alertId: row.alert_id,
    matchId: row.match_id,
    saleId: row.sale_id,
    alertName: stringValue(alert.name) || "Alerte",
    saleTitle: cleanSaleTitle(stringValue(sale.title)),
    city: stringValue(sale.city),
    department: stringValue(sale.department),
    reasons: arrayOfStrings(match.reasons),
    marketDiscountPct: numberValue(match.marketDiscountPct),
    notificationKind: row.notification_kind,
    deliveryChannel: row.delivery_channel,
    deliveryStatus: row.delivery_status,
    scheduledFor: row.scheduled_for,
    sentAt: row.sent_at,
    readAt: row.read_at,
    dismissedAt: row.dismissed_at,
    createdAt: row.created_at,
  };
}

function clampLimit(value: number, max: number): number {
  return Math.max(1, Math.min(max, Math.floor(value || 1)));
}
