import "server-only";
import { createHash } from "node:crypto";
import { errorDetailForLog } from "@/lib/error-detail-for-log";
import { formatWeekdayDate } from "@/lib/format/dates";
import { resolveNoReplyEmailConfig } from "@/lib/email-alerts";
import { openSendGate, resendLimit } from "@/lib/resend-limits";
import { sendTrackedEmail } from "@/lib/send-tracked-email";
import {
  describeSaleChange,
  GRAVE_SALE_STATUSES,
  isSourceAbsenceChange,
  SOURCE_ABSENCE_DETAIL,
} from "@/lib/sale-change-display";
import type { SaleChangeEventSummary } from "@/lib/sale-change-monitor";
import { SALE_CALENDAR_DISCLAIMER, type SaleCalendarRow } from "@/lib/sale-calendar";
import { calendarDaysBetween } from "@/lib/calendar-day";
import { localDateKey, localToday } from "@/lib/paris-time";
import {
  buildSaleReminderMessage,
  type SaleReminderItem,
  type SaleReminderKind,
} from "@/lib/sale-reminder-emails";
import { saleRemindersMode, type EmailFeatureMode } from "@/lib/email-feature-mode";
import { saleDisplayTime, seoPropertyLabel, tribunalDisplayName } from "@/lib/seo";
import {
  EMAIL_PASS_BUDGET_MS,
  followedCalendar,
  followedSalesInWindow,
  type FollowedSale,
  runEmailPass,
} from "@/lib/email-campaign-pass";
import { postponedDue } from "@/lib/postponed-sale";
import { saleTimeZone } from "@/lib/sale-timezone";

/**
 * Rappels d'audience (J-7, J-1) et avertissements graves sur les ventes qu'une personne suit
 * (favoris et ventes débloquées), envoyés une fois par jour par le cron `sale-reminders`.
 *
 * Règles (décisions du propriétaire du 19/10/2026) :
 * - consentement distinct, jamais pré-coché, retirable (voir `notification-preferences.ts`) ;
 * - `SALE_REMINDERS_MODE` : `off` (défaut) n'envoie rien, `internal` n'écrit qu'aux administrateurs,
 *   `on` à toutes les personnes ayant consenti ;
 * - une date n'est annoncée que si la base la juge sourcée (`get_public_sale_calendar_event` :
 *   audience au tribunal, à venir, ni reportée ni contradictoire) ou si c'est la nouvelle date connue
 *   d'une vente reportée (sa clôture si elle est ouverte plusieurs jours), avec la mention « à vérifier
 *   auprès de l'avocat poursuivant » (ou de l'organisateur, hors du tribunal : `withSaleContact`) ;
 * - un rappel J-7 ou J-1 n'est envoyé que si la vente a été revérifiée à la source depuis moins de
 *   36 h (`isSourceCheckStale`) ; ceux qui sont écartés sont comptés (`skippedStale`) et le
 *   passage échoue quand ils dépassent 20 % des rappels dus ;
 * - les avertissements se limitent aux cas graves lus dans les événements du suivi des changements
 *   (`audience_changed`, `status_changed`) : date modifiée, vente retirée, reportée ou adjugée ;
 * - un rappel n'est jamais envoyé deux fois : il est réservé dans `sale_reminder_dispatches`
 *   (clé unique) avant l'envoi.
 */

/** Jours avant l'audience auxquels on rappelle. */
const REMINDER_DAYS: ReadonlyArray<{ days: number; kind: "audience_j7" | "audience_j1" }> = [
  { days: 7, kind: "audience_j7" },
  { days: 1, kind: "audience_j1" },
];

/** Les événements de changement plus anciens ne sont plus relus (le cron passe chaque jour). */
const WARNING_LOOKBACK_HOURS = 72;
/** Au plus ce nombre d'éléments par email : au-delà, un second email part (rien n'est perdu). */
export const MAX_REMINDER_ITEMS_PER_EMAIL = 10;
/**
 * Au plus ce nombre d'emails par personne et par passage. Un reste éventuel (de quoi dépasser
 * 50 éléments) fait échouer le passage : le rattrapage de 09:15 envoie la suite.
 */
export const MAX_EMAILS_PER_USER = 5;
const DAY_MS = 86_400_000;
/** Pas du décalage quotidien de l'ordre de départ (nombre d'or : les points de départ tournent). */
const START_ROTATION_STEP = 0.6180339887498949;
/**
 * Au plus ce nombre de ventes examinées par personne pour un rappel d'audience. Seules les ventes
 * dont la date stockée tombe dans la fenêtre utile (aujourd'hui à J+7) sont retenues, les plus
 * proches d'abord : au-delà, la personne est comptée dans `truncatedUsers`.
 */
const MAX_FOLLOWED_SALES_PER_USER = 300;
/**
 * Un rappel d'audience (J-7, J-1) n'est envoyé que si la vente a été revue à la source depuis moins
 * de ce délai : une date que personne n'a revérifiée depuis plus d'un jour et demi peut être périmée.
 */
const MAX_SOURCE_CHECK_AGE_HOURS = 36;
/** Au-delà de cette part de rappels d'audience écartés faute de vérification récente, le passage échoue. */
const MAX_STALE_SKIP_SHARE = 0.2;
const DATE_TO_CONFIRM = "Nouvelle date à confirmer auprès de l’avocat poursuivant.";

/**
 * Raison courte d'un envoi en échec, conservée au journal à la place du texte d'erreur (qui pouvait
 * reprendre jusqu'à 500 caractères de la réponse du prestataire). Liste fermée, reprise par la
 * contrainte `sale_reminder_dispatches_error_code_check` (migration 20261029130100).
 */
export const SALE_REMINDER_FAILURE_CODES = [
  /** Aucune adresse email, ou adresse non confirmée. */
  "email_unavailable",
  /** La lecture de l'adresse du compte a échoué. */
  "email_lookup_failed",
  /** Le message n'a pas pu être construit. */
  "message_build_failed",
  /** Le prestataire d'envoi a refusé ou n'a pas répondu. */
  "send_failed",
  /** L'envoi est parti mais le journal n'a pas pu être mis à jour. */
  "journal_failed",
] as const;
export type SaleReminderFailureCode = (typeof SALE_REMINDER_FAILURE_CODES)[number];

/** Accès aux données : réel en production (`sale-reminders-store.ts`), simulé dans les tests. */
export interface SaleReminderStore {
  /** Personnes ayant un consentement actif, daté et versionné aux rappels. */
  listConsentingUserIds(): Promise<string[]>;
  /** Parmi ces personnes, les administrateurs (mode `internal`). */
  filterAdminUserIds(userIds: string[]): Promise<Set<string>>;
  /** Tous les favoris et ventes débloquées, avec leur date d'audience stockée. */
  followedSales(userId: string): Promise<FollowedSale[]>;
  /**
   * Dernière vérification de chaque vente à la source (`last_seen_at` et `source_checks`), `null`
   * quand elle est inconnue.
   */
  lastVerifiedAt(saleIds: string[]): Promise<Map<string, string | null>>;
  /** Ventes publiquement visibles (hors quarantaine). */
  visibleSaleIds(saleIds: string[]): Promise<Set<string>>;
  /** Faits publics de la date d'audience d'une vente (`get_public_sale_calendar_event`). */
  calendarEvent(saleId: string): Promise<SaleCalendarRow | null>;
  /** Événements de changement détectés depuis `since` sur ces ventes, non masqués. */
  recentChangeEvents(
    userId: string,
    saleIds: string[],
    since: Date,
  ): Promise<SaleChangeEventSummary[]>;
  /** Nouvelle date connue de ces ventes reportées ; une lecture en échec n'en rend aucune, sans erreur. */
  postponedNewDates(saleIds: string[]): Promise<ReadonlyMap<string, string>>;
  /** Réserve un rappel : l'identifiant de la ligne du journal, ou `null` s'il a déjà été traité. */
  claim(args: {
    userId: string;
    saleId: string;
    kind: SaleReminderKind;
    dedupeKey: string;
    mode: Exclude<EmailFeatureMode, "off">;
    payload: Record<string, unknown>;
  }): Promise<string | null>;
  markSent(ids: string[], args: { messageId: string | null; at: Date }): Promise<void>;
  markFailed(ids: string[], args: { error: SaleReminderFailureCode }): Promise<void>;
  /** Rend l'essai d'envois refusés pour limite (`releaseEmailClaim`). */
  release(ids: string[]): Promise<void>;
  userEmail(userId: string): Promise<string | null>;
  /** Purge les lignes anciennes du journal ; renvoie leur nombre. */
  purgeJournal(): Promise<number>;
}

export type SaleReminderRunSummary = {
  mode: EmailFeatureMode;
  /** Vrai quand l'envoi d'emails est configuré (clé Resend, expéditeur, adresse du site). */
  configured: boolean;
  consentingUsers: number;
  recipients: number;
  /** Rappels détectés avant le dédoublonnage du journal. */
  candidates: number;
  /** Rappels réservés au journal, donc à envoyer (les autres l'avaient déjà été). */
  claimed: number;
  emailsSent: number;
  emailsFailed: number;
  /** Rappels envoyés, par motif. */
  sentByKind: Record<SaleReminderKind, number>;
  purgedJournalRows: number;
  /** Vrai quand le temps imparti s'est écoulé avant la fin : le passage doit être rejoué. */
  truncated: boolean;
  /** Éléments détectés mais non réservés faute de place (plus de 50 pour une personne). */
  deferred: number;
  /** Comptes reportés sans consommer d'essai : le prestataire n'accepte plus d'envois, ou réserve atteinte. */
  deferredAccountCount: number;
  /** Rappels d'audience (J-7, J-1) dus aujourd'hui, avant la garde de fraîcheur. */
  audienceDue: number;
  /** Rappels d'audience non envoyés faute de vérification récente de la vente à la source. */
  skippedStale: number;
  /** Personnes dont plus de 300 ventes tombent dans la fenêtre : les plus lointaines sont ignorées. */
  truncatedUsers: number;
  skipped: "off" | "not_configured" | null;
};

function emptySummary(mode: EmailFeatureMode): SaleReminderRunSummary {
  return {
    mode,
    configured: false,
    consentingUsers: 0,
    recipients: 0,
    candidates: 0,
    claimed: 0,
    emailsSent: 0,
    emailsFailed: 0,
    sentByKind: { audience_j7: 0, audience_j1: 0, date_changed: 0, status_changed: 0 },
    purgedJournalRows: 0,
    truncated: false,
    deferred: 0,
    deferredAccountCount: 0,
    audienceDue: 0,
    skippedStale: 0,
    truncatedUsers: 0,
    skipped: null,
  };
}

type DetectedReminder = {
  kind: SaleReminderKind;
  saleId: string;
  dedupeKey: string;
  item: SaleReminderItem;
  /** Ce qui est annoncé, conservé au journal pour mesurer les fausses alertes. */
  payload: Record<string, unknown>;
};

const KIND_PRIORITY: Record<SaleReminderKind, number> = {
  status_changed: 0,
  date_changed: 1,
  audience_j1: 2,
  audience_j7: 3,
};

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** « Maison à Bordeaux » : le type de bien et la commune publics, jamais l'adresse. */
export function publicTitle(row: Pick<SaleCalendarRow, "property_type" | "city"> | null): string {
  if (!row) return "Vente suivie";
  const city = row.city?.replace(/\s+/g, " ").trim();
  return `${seoPropertyLabel(row.property_type)}${city ? ` à ${city}` : ""}`;
}

export function publicLocation(
  row: Pick<SaleCalendarRow, "tribunal_name" | "tribunal_city"> | null,
): string {
  if (!row) return "";
  return (
    tribunalDisplayName({ tribunal_name: row.tribunal_name, tribunal_city: row.tribunal_city }) ??
    ""
  );
}

/**
 * Le rappel d'audience du jour pour une date sourcée, ou `null`. Aujourd'hui et le jour de
 * l'audience sont comparés en jours civils du lieu de la vente : une audience sans heure connue se rappelle
 * comme les autres, sans heure inventée.
 */
export function audienceReminderFor(
  row: SaleCalendarRow,
  now: Date,
): { kind: "audience_j7" | "audience_j1"; dayKey: string; item: SaleReminderItem } | null {
  if (!row.exportable || !row.sale_date) return null;
  const hearing = parseDate(row.sale_date);
  if (!hearing) return null;
  const timeZone = saleTimeZone(row);
  const dayKey = localDateKey(hearing, timeZone);
  const days = calendarDaysBetween(localToday(now, timeZone), dayKey);
  const match = REMINDER_DAYS.find((reminder) => reminder.days === days);
  const dateText = formatWeekdayDate(row.sale_date, null, timeZone);
  if (!match || !dateText) return null;
  const time = row.date_only === false ? saleDisplayTime(row.sale_date, timeZone) : null;
  return {
    kind: match.kind,
    dayKey,
    item: {
      kind: match.kind,
      saleId: row.id,
      title: publicTitle(row),
      location: publicLocation(row),
      headline: match.days === 1 ? "Votre audience est demain" : "Votre audience est dans 7 jours",
      detail: `Audience : ${dateText}${time ? ` à ${time}` : ""}`,
    },
  };
}

/**
 * L'avertissement grave d'un événement de changement, ou `null` :
 * - date d'audience modifiée vers un autre jour (pas un simple changement d'heure le même jour),
 *   qui n'est pas déjà passé ;
 * - statut passé à reportée, retirée, annulée ou adjugée.
 * Le prix, les documents et le score ne déclenchent jamais d'email.
 */
export function graveWarningFor(
  event: SaleChangeEventSummary,
  now: Date,
  timeZone?: string,
): {
  kind: "date_changed" | "status_changed";
  headline: string;
  /** Vrai quand le « retrait » est déduit de l'absence de l'annonce à sa source, pas annoncé par elle. */
  sourceAbsence?: true;
} | null {
  const described = describeSaleChange(event);
  if (!described) return null;
  if (event.eventKind === "audience_changed") {
    const previous = parseDate(event.changeSummary.previousValue);
    const current = parseDate(event.changeSummary.currentValue);
    if (!previous || !current) return null;
    if (localDateKey(previous, timeZone) === localDateKey(current, timeZone)) return null;
    if (localDateKey(current, timeZone) < localToday(now, timeZone)) return null;
    return { kind: "date_changed", headline: "La date de l’audience a changé" };
  }
  if (event.eventKind === "status_changed") {
    const current = event.changeSummary.currentValue;
    if (typeof current !== "string" || !GRAVE_SALE_STATUSES.has(current.toLowerCase())) return null;
    // Une annonce retirée par le pipeline parce qu'elle manque à sa source n'est pas « retirée » : on
    // dit seulement qu'elle a disparu de la source, à vérifier (`described.label` porte ce texte).
    return isSourceAbsenceChange(event)
      ? { kind: "status_changed", headline: described.label, sourceAbsence: true }
      : { kind: "status_changed", headline: described.label };
  }
  return null;
}

/**
 * Vrai quand la vente n'a pas été revue à la source depuis plus de MAX_SOURCE_CHECK_AGE_HOURS, ou
 * que sa dernière vérification est inconnue : sans preuve de fraîcheur, on n'annonce pas la date.
 */
export function isSourceCheckStale(lastVerifiedAt: string | null, now: Date): boolean {
  const verified = parseDate(lastVerifiedAt);
  if (!verified) return true;
  return now.getTime() - verified.getTime() > MAX_SOURCE_CHECK_AGE_HOURS * 3_600_000;
}

/** Ce qui est à rappeler à une personne aujourd'hui (avant le dédoublonnage du journal). */
async function detectRemindersForUser({
  store,
  userId,
  now,
  stats,
}: {
  store: SaleReminderStore;
  userId: string;
  now: Date;
  /** Compteurs du passage, incrémentés ici (le résumé du passage convient). */
  stats?: Pick<SaleReminderRunSummary, "audienceDue" | "skippedStale" | "truncatedUsers">;
}): Promise<DetectedReminder[]> {
  const followed = await store.followedSales(userId);
  if (!followed.length) return [];
  const visible = await store.visibleSaleIds(followed.map((sale) => sale.id));
  const followedVisible = followed.filter((sale) => visible.has(sale.id));
  if (!followedVisible.length) return [];

  const detected = new Map<string, DetectedReminder>();
  const add = (reminder: DetectedReminder) => {
    const key = `${reminder.saleId}|${reminder.kind}|${reminder.dedupeKey}`;
    if (!detected.has(key)) detected.set(key, reminder);
  };
  const calendarOf = followedCalendar(store, followedVisible);

  // 1. Rappels d'audience : seulement les ventes dont la date stockée tombe dans la fenêtre (les plus
  // proches d'abord, MAX_FOLLOWED_SALES_PER_USER au plus), puis la base confirme que la date est
  // sourcée et que la vente a été revérifiée à la source récemment.
  const inWindow = followedSalesInWindow(followedVisible, now, {
    maxDays: Math.max(...REMINDER_DAYS.map((reminder) => reminder.days)),
    limit: MAX_FOLLOWED_SALES_PER_USER,
  });
  if (stats && inWindow.truncated) stats.truncatedUsers += 1;
  const examined = inWindow.sales;
  const verifiedAt = examined.length
    ? await store.lastVerifiedAt(examined.map((sale) => sale.id))
    : new Map<string, string | null>();
  for (const sale of examined) {
    const row = await calendarOf(sale.id);
    const reminder = row ? audienceReminderFor(row, now) : null;
    if (!reminder) continue;
    if (stats) stats.audienceDue += 1;
    if (isSourceCheckStale(verifiedAt.get(sale.id) ?? null, now)) {
      if (stats) stats.skippedStale += 1;
      continue;
    }
    add({
      kind: reminder.kind,
      saleId: sale.id,
      dedupeKey: reminder.dayKey,
      item: reminder.item,
      payload: { headline: reminder.item.headline, detail: reminder.item.detail },
    });
  }

  // 2. Avertissements graves, lus dans les événements du suivi des changements.
  const since = new Date(now.getTime() - WARNING_LOOKBACK_HOURS * 3_600_000);
  const events = await store.recentChangeEvents(
    userId,
    followedVisible.map((sale) => sale.id),
    since,
  );
  const newDates = events.length
    ? await store.postponedNewDates([...new Set(events.map(({ saleId }) => saleId))])
    : new Map<string, string>();
  for (const event of events) {
    const { timeZone, venueType, closesAt } =
      followedVisible.find(({ id }) => id === event.saleId) ?? {};
    const warning = graveWarningFor(event, now, timeZone);
    if (!warning) continue;
    // Le type de bien, la commune et la nouvelle date viennent de la base publique : une date que
    // la base ne juge pas sourcée est annoncée « à confirmer », jamais recopiée.
    const row = await calendarOf(event.saleId);
    const sourced = warning.kind === "date_changed" && row?.exportable && row.sale_date;
    const postponedNewDate = newDates.get(event.saleId);
    const due = sourced ? null : postponedDue({ postponedNewDate, closesAt, timeZone }, now);
    const newDay = due?.closing
      ? `clôture le ${due.day}`
      : formatWeekdayDate(sourced || (due && postponedNewDate), null, timeZone);
    const dateDetail = newDay
      ? `Nouvelle date : ${newDay}. ${SALE_CALENDAR_DISCLAIMER}`
      : DATE_TO_CONFIRM;
    const detail =
      warning.kind === "date_changed" || warning.headline === "Vente reportée"
        ? dateDetail
        : warning.sourceAbsence
          ? SOURCE_ABSENCE_DETAIL
          : "Statut à vérifier auprès de l’avocat poursuivant.";
    add({
      kind: warning.kind,
      saleId: event.saleId,
      dedupeKey: event.fingerprint,
      item: {
        kind: warning.kind,
        saleId: event.saleId,
        title: publicTitle(row),
        location: publicLocation(row),
        headline: warning.headline,
        detail,
        venueType,
      },
      payload: {
        headline: warning.headline,
        field: event.changeSummary.field ?? null,
        previousValue: event.changeSummary.previousValue ?? null,
        currentValue: event.changeSummary.currentValue ?? null,
        detectedAt: event.detectedAt,
      },
    });
  }

  return [...detected.values()].sort((a, b) => KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind]);
}

/**
 * Ordre de traitement des personnes : trié, puis décalé d'un nombre qui dépend du jour (le
 * rattrapage part de l'autre moitié de l'anneau). Sans cela, une troncature par le délai écarterait
 * chaque jour les mêmes personnes, et le rattrapage referait le même travail avant d'arriver au même
 * endroit.
 */
export function rotateRecipients(userIds: readonly string[], now: Date, catchUp = false): string[] {
  const sorted = [...userIds].sort();
  if (sorted.length < 2) return sorted;
  const day = Math.floor(now.getTime() / DAY_MS);
  const base = Math.floor(sorted.length * ((day * START_ROTATION_STEP) % 1));
  const start = (base + (catchUp ? Math.floor(sorted.length / 2) : 0)) % sorted.length;
  return [...sorted.slice(start), ...sorted.slice(0, start)];
}

/**
 * Fait échouer le passage quand il n'a pas tout traité (temps écoulé, éléments non réservés ou
 * envois refusés) : `runMonitoredCron` le note en échec, donc le rattrapage de 09:15 s'exécute
 * et la supervision le voit. Les rappels déjà envoyés ne repartent pas (journal) ; les lignes
 * `failed` (moins de trois essais) et les `pending` orphelines de plus d'une heure sont reprises.
 */
export function assertSaleRemindersComplete(summary: SaleReminderRunSummary): void {
  const staleShare = summary.audienceDue > 0 ? summary.skippedStale / summary.audienceDue : 0;
  const problems = [
    summary.truncated ? "passage interrompu par le délai imparti" : null,
    staleShare > MAX_STALE_SKIP_SHARE
      ? `${summary.skippedStale} rappel(s) d'audience sur ${summary.audienceDue} écarté(s) faute de vérification récente à la source`
      : null,
    summary.emailsFailed > 0 ? `${summary.emailsFailed} envoi(s) en échec` : null,
    summary.deferred > 0 ? `${summary.deferred} rappel(s) non réservé(s) faute de place` : null,
  ].filter((problem): problem is string => problem !== null);
  if (problems.length) {
    throw new Error(
      `Rappels d'audience incomplets : ${problems.join(", ")} (${summary.emailsSent} email(s) envoyé(s)).`,
    );
  }
}

/**
 * Passage quotidien. En mode `off` il ne lit rien et ne touche à rien. En `internal` seuls les
 * administrateurs ayant consenti reçoivent les emails (objet préfixé « [Test interne] »).
 */
export async function runSaleReminders({
  store,
  now = new Date(),
  env = process.env,
  fetchImpl = fetch,
  mode = saleRemindersMode(env),
  catchUp = false,
}: {
  store: SaleReminderStore;
  now?: Date;
  env?: Pick<NodeJS.ProcessEnv, string>;
  fetchImpl?: typeof fetch;
  mode?: EmailFeatureMode;
  /** Passage de rattrapage (09:15) : il part de l'autre moitié de l'ordre des personnes. */
  catchUp?: boolean;
}): Promise<SaleReminderRunSummary> {
  const summary = emptySummary(mode);
  if (mode === "off") return { ...summary, skipped: "off" };

  const config = resolveNoReplyEmailConfig(env);
  if (!config.configured || !config.apiKey || !config.from || !config.appUrl) {
    return { ...summary, skipped: "not_configured" };
  }
  summary.configured = true;
  const { apiKey, from, appUrl } = config;
  const sendMode: "internal" | "on" = mode;

  const consenting = await store.listConsentingUserIds();
  summary.consentingUsers = consenting.length;
  let recipients = consenting;
  if (mode === "internal" && consenting.length) {
    const admins = await store.filterAdminUserIds(consenting);
    recipients = consenting.filter((userId) => admins.has(userId));
  }
  summary.recipients = recipients.length;
  recipients = rotateRecipients(recipients, now, catchUp);

  const deadline = Date.now() + EMAIL_PASS_BUDGET_MS;
  // Email indispensable : il part tant que le prestataire l'accepte, réserve comprise.
  const gate = openSendGate({ reserve: false });
  async function processUser(userId: string) {
    const detected = await detectRemindersForUser({ store, userId, now, stats: summary });
    summary.candidates += detected.length;
    if (!detected.length) return;

    // Réserve d'abord (le journal garantit qu'un rappel ne part jamais deux fois), dans l'ordre
    // d'urgence, dans la limite de MAX_EMAILS_PER_USER emails : le reste est compté et fait
    // échouer le passage, le rattrapage le réserve (les déjà réservés sont sautés).
    const maxItems = MAX_REMINDER_ITEMS_PER_EMAIL * MAX_EMAILS_PER_USER;
    const claimed: Array<{ reminder: DetectedReminder; id: string }> = [];
    let visited = 0;
    for (const reminder of detected) {
      if (claimed.length >= maxItems) break;
      visited += 1;
      const id = await store.claim({
        userId,
        saleId: reminder.saleId,
        kind: reminder.kind,
        dedupeKey: reminder.dedupeKey,
        mode: sendMode,
        payload: reminder.payload,
      });
      if (id) claimed.push({ reminder, id });
    }
    summary.deferred += detected.length - visited;
    summary.claimed += claimed.length;
    if (!claimed.length) return;
    const allIds = claimed.map(({ id }) => id);

    // Un échec ne garde au journal qu'un code court (SALE_REMINDER_FAILURE_CODES) : le détail du
    // prestataire va aux journaux d'exécution, jamais dans la base.
    const fail = async (ids: string[], code: SaleReminderFailureCode, error?: unknown) => {
      console.error(
        JSON.stringify({
          scope: "sale-reminders.failure",
          code,
          ...(error === undefined ? {} : { detail: errorDetailForLog(error).slice(0, 200) }),
        }),
      );
      // Refus pour limite : l'email n'est pas parti, il ne consomme pas d'essai.
      if (resendLimit(error)) await store.release(ids);
      else await store.markFailed(ids, { error: code });
      summary.emailsFailed += 1;
    };

    let recipient: string | null;
    try {
      recipient = await store.userEmail(userId);
    } catch (error) {
      await fail(allIds, "email_lookup_failed", error);
      return;
    }
    if (!recipient) {
      // `readUserEmail` rend aussi `null` pour une adresse non confirmée.
      await fail(allIds, "email_unavailable");
      return;
    }

    // Un email par groupe de MAX_REMINDER_ITEMS_PER_EMAIL éléments, les plus urgents d'abord.
    for (let start = 0; start < claimed.length; start += MAX_REMINDER_ITEMS_PER_EMAIL) {
      const group = claimed.slice(start, start + MAX_REMINDER_ITEMS_PER_EMAIL);
      const ids = group.map(({ id }) => id);
      let stage: SaleReminderFailureCode = "message_build_failed";
      try {
        const message = buildSaleReminderMessage({
          userId,
          items: group.map(({ reminder }) => reminder.item),
          recipientEmail: recipient,
          from,
          appUrl,
          internal: sendMode === "internal",
          now,
          env,
        });
        const key = createHash("sha256")
          .update([...ids].sort().join(","))
          .digest("hex")
          .slice(0, 24);
        stage = "send_failed";
        const result = await sendTrackedEmail({
          apiKey,
          message,
          idempotencyKey: `immojudis-sale-reminders-${userId}-${key}`,
          fetchImpl,
          category: "reminder",
          templateKey: "sale_reminder",
          mode: sendMode,
          userId,
        });
        gate.accepted(result);
        stage = "journal_failed";
        await store.markSent(ids, { messageId: result.id, at: new Date() });
        summary.emailsSent += 1;
        for (const { reminder } of group) summary.sentByKind[reminder.kind] += 1;
      } catch (error) {
        if (gate.refused(error) === "quota") {
          await store.release(claimed.slice(start).map(({ id }) => id));
          summary.deferredAccountCount += 1;
          return;
        }
        await fail(ids, stage, error);
      }
    }
  }

  const pass = await runEmailPass(recipients, processUser, {
    deadline,
    gate,
    name: "Sale reminders",
  });
  summary.truncated = pass.truncated;
  summary.deferredAccountCount += pass.deferredAccountCount;

  summary.purgedJournalRows = await store.purgeJournal();
  return summary;
}
