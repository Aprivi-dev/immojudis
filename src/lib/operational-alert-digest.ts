import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { ResendEmailMessage } from "@/lib/email-alerts";
import {
  emailButton,
  emailHeading,
  emailLayout,
  emailParagraph,
  emailPreheaderFrom,
} from "@/lib/email-layout";
import { formatDateTime } from "@/lib/format/dates";
import { escapeHtml } from "@/lib/guards";
import { runMonitoredJob } from "@/lib/monitored-job.server";
import {
  describeOperationalAlert,
  operationalAlertSeverityLabel,
} from "@/lib/operational-alert-labels";
import { resolveOperationalAlertEmailConfig } from "@/lib/operational-alerts";
import { PARIS_TIME_ZONE, parisDateKey } from "@/lib/paris-time";
import { ResendRejectedError } from "@/lib/resend-limits";
import { sendTrackedEmail } from "@/lib/send-tracked-email";
import { resolveSiteOrigin } from "@/lib/site-url";

/**
 * Résumé du matin des alertes d'exploitation : tout ce que `deliverOperationalAlertNotifications` n'envoie
 * pas tout de suite par email (avertissements, fermetures, rappels).
 *
 * Il ne dépend d'aucune file : il lit l'état des alertes (`operational_alerts`) et ce qui a changé depuis le
 * dernier résumé réussi, journalisé sous `OPERATIONAL_ALERT_DIGEST_JOB` dans `operational_job_runs`. Un résumé en
 * échec est donc refait au passage suivant d'`operational-health`, et reprend au même point.
 *
 * Une alerte ouverte n'est jamais oubliée : elle est listée chaque matin. Une fermeture peut manquer à une adresse
 * déjà servie, si elle survient avant le nouvel essai du même jour pour une autre adresse en échec.
 */
export const OPERATIONAL_ALERT_DIGEST_JOB = "operational-alert-digest";
/** Premier passage à partir de 7 h, à Paris. */
const DIGEST_HOUR = 7;
const PARIS_HOUR = new Intl.DateTimeFormat("en-CA", {
  timeZone: PARIS_TIME_ZONE,
  hour: "2-digit",
  hourCycle: "h23",
});
const DAY_MS = 86_400_000;
const DEFAULT_ORIGIN = "https://immojudis.com";

type DigestAlert = {
  label: string;
  /** Nom de l'écran où agir. */
  place: string;
  severity: string;
  openedAt: string;
  resolvedAt: string | null;
};

type OperationalAlertDigest = {
  /** Début de la période : dernier résumé réussi. */
  since: string;
  opened: DigestAlert[];
  closed: DigestAlert[];
  stillOpen: DigestAlert[];
};

export async function loadOperationalAlertDigest(since: string): Promise<OperationalAlertDigest> {
  const { data, error } = await supabaseAdmin
    .from("operational_alerts")
    .select("alert_key,severity,status,first_seen_at,reopened_at,resolved_at")
    .or(`status.eq.open,resolved_at.gte.${since}`);
  if (error) throw error;

  const digest: OperationalAlertDigest = { since, opened: [], closed: [], stillOpen: [] };
  for (const row of data) {
    const { label, place } = describeOperationalAlert(row.alert_key);
    const openedAt = row.reopened_at ?? row.first_seen_at;
    const alert = {
      label,
      place: place.label,
      severity: row.severity,
      openedAt,
      resolvedAt: row.resolved_at,
    };
    if (row.status !== "open") digest.closed.push(alert);
    else if (Date.parse(openedAt) >= Date.parse(since)) digest.opened.push(alert);
    else digest.stillOpen.push(alert);
  }
  for (const list of [digest.opened, digest.closed, digest.stillOpen]) list.sort(bySeverityThenAge);
  return digest;
}

function bySeverityThenAge(a: DigestAlert, b: DigestAlert): number {
  return (
    Number(b.severity === "critical") - Number(a.severity === "critical") ||
    Date.parse(a.openedAt) - Date.parse(b.openedAt)
  );
}

function alertLine(alert: DigestAlert): string {
  const start = `${alert.label}. Ouverte le ${formatDateTime(alert.openedAt)}`;
  return alert.resolvedAt
    ? `${start}, refermée le ${formatDateTime(alert.resolvedAt)}.`
    : `${start}. À voir dans « ${alert.place} ».`;
}

function digestSubject({ opened, closed, stillOpen }: OperationalAlertDigest): string {
  const plural = (count: number) => (count > 1 ? "s" : "");
  const parts = [
    opened.length ? `${opened.length} nouvelle${plural(opened.length)}` : null,
    closed.length ? `${closed.length} refermée${plural(closed.length)}` : null,
    stillOpen.length ? `${stillOpen.length} toujours ouverte${plural(stillOpen.length)}` : null,
  ];
  return `[Immojudis] Alertes du matin : ${parts.filter(Boolean).join(", ")}`;
}

/** L'email : libellés, gravité et dates seulement. Ni clé technique, ni détail de l'alerte. */
export function buildOperationalAlertDigestMessage(
  digest: OperationalAlertDigest,
  { from, to, appUrl }: { from: string; to: string; appUrl: string },
): ResendEmailMessage {
  const title = "Alertes du matin";
  const subject = digestSubject(digest);
  const panelUrl = `${appUrl}/admin`;
  const notice = `Ce message dit ce qui a changé depuis le ${formatDateTime(digest.since)}. Une alerte critique qui s’ouvre est envoyée tout de suite, sans attendre ce résumé.`;
  const blocks = [
    { heading: "Nouvelles alertes", alerts: digest.opened },
    { heading: "Alertes refermées", alerts: digest.closed },
    { heading: "Alertes toujours ouvertes", alerts: digest.stillOpen },
  ].filter(({ alerts }) => alerts.length > 0);

  const text = [
    title,
    "",
    ...blocks.flatMap(({ heading, alerts }) => [
      `${heading} (${alerts.length}) :`,
      ...alerts.map(
        (alert) => `- ${operationalAlertSeverityLabel(alert.severity)} : ${alertLine(alert)}`,
      ),
      "",
    ]),
    `Voir les alertes ouvertes : ${panelUrl}`,
    "",
    notice,
  ].join("\n");

  const lists = blocks.map(({ heading, alerts }) => {
    const items = alerts.map(
      (alert) =>
        `<li style="margin:0 0 6px;"><strong>${escapeHtml(operationalAlertSeverityLabel(alert.severity))}</strong> : ${escapeHtml(alertLine(alert))}</li>`,
    );
    return `${emailHeading(`${heading} (${alerts.length})`, 2, { marginTop: 18 })}<ul class="ej-body" style="margin:0 0 16px;padding:0 0 0 18px;">${items.join("")}</ul>`;
  });
  // Email interne : le cadre commun sans pied (comme les alertes d'exploitation).
  const html = emailLayout({
    title: subject,
    preheader: emailPreheaderFrom(
      blocks.map(({ heading, alerts }) => `${heading} : ${alerts.length}`).join(" · "),
    ),
    content: [
      emailHeading(title),
      ...lists,
      emailButton(panelUrl, "Voir les alertes ouvertes"),
      emailParagraph(escapeHtml(notice), { tone: "muted", size: "caption", marginBottom: 0 }),
    ].join(""),
    footer: null,
  });
  return { from, to, replyTo: null, subject, html, text };
}

/** Début du dernier résumé réussi ; un jour en arrière pour le tout premier. */
async function lastDigestStart(now: Date): Promise<string> {
  const { data, error } = await supabaseAdmin
    .from("operational_job_runs")
    .select("started_at")
    .eq("job_name", OPERATIONAL_ALERT_DIGEST_JOB)
    .eq("status", "success")
    .order("started_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  return data[0]?.started_at ?? new Date(now.getTime() - DAY_MS).toISOString();
}

/**
 * Envoie le résumé du jour s'il est dû : à partir de 7 h à Paris, une fois par jour, jamais s'il n'y a rien à
 * dire. Appelée à chaque passage d'`operational-health`. Un envoi en échec rend `ok: false`.
 */
export async function sendDueOperationalAlertDigest({
  now = new Date(),
  env = process.env,
}: { now?: Date; env?: Pick<NodeJS.ProcessEnv, string> } = {}): Promise<{
  ok: boolean;
  sent: number;
}> {
  const today = parisDateKey(now);
  if (Number(PARIS_HOUR.format(now)) < DIGEST_HOUR) return { ok: true, sent: 0 };
  const config = resolveOperationalAlertEmailConfig(env);
  if (!config) return { ok: true, sent: 0 };
  const since = await lastDigestStart(now);
  if (parisDateKey(new Date(since)) === today) return { ok: true, sent: 0 };

  let sent = 0;
  const outcome = await runMonitoredJob(
    OPERATIONAL_ALERT_DIGEST_JOB,
    async () => {
      const digest = await loadOperationalAlertDigest(since);
      const count = {
        opened: digest.opened.length,
        closed: digest.closed.length,
        stillOpen: digest.stillOpen.length,
      };
      if (!count.opened && !count.closed && !count.stillOpen) return { ...count, sent };
      const appUrl = resolveSiteOrigin(env, DEFAULT_ORIGIN) ?? DEFAULT_ORIGIN;
      let failed = 0;
      for (const to of config.to) {
        try {
          await sendTrackedEmail({
            apiKey: config.apiKey,
            idempotencyKey: `${OPERATIONAL_ALERT_DIGEST_JOB}-${today}-${to}`.slice(0, 256),
            fetchImpl: fetch,
            message: buildOperationalAlertDigestMessage(digest, { from: config.from, to, appUrl }),
            category: "operations",
            templateKey: "operations_digest",
          });
          sent += 1;
        } catch (error) {
          // 409 : la clé du jour a déjà servi pour cette adresse, lors d'un essai où une autre a échoué.
          if (!(error instanceof ResendRejectedError && error.status === 409)) failed += 1;
        }
      }
      if (failed) throw new Error(`Résumé des alertes : ${failed} envoi(s) en échec.`);
      return { ...count, sent };
    },
    // Pas de reprise sur place : le passage suivant d'operational-health refait le résumé.
    { retryDelaysMs: [] },
  );
  return { ok: outcome.ok, sent };
}
