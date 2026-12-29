import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sendFailureDetail } from "@/lib/resend-limits";
import { sendTrackedEmail } from "@/lib/send-tracked-email";
import { serverEnv } from "@/lib/env";
import {
  emailKeyValueRows,
  emailLayout,
  emailParagraph,
  emailPreformatted,
} from "@/lib/email-layout";
import { formatDateTime } from "@/lib/format/dates";
import { escapeHtml } from "@/lib/guards";
import { errorCode } from "@/lib/log-error-code";
import { OPERATIONAL_ALERT_IDENTIFIERS_KEY } from "@/lib/operational-alert-identifiers";
import { describeOperationalAlert } from "@/lib/operational-alert-labels";

export type OperationalAlertNotification = {
  alert_key: string;
  category: string;
  severity: "warning" | "critical";
  event_type: "opened" | "updated" | "escalated" | "resolved";
  details: Record<string, unknown>;
  notification_version: number;
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
};

/** L'alerte telle qu'elle part vers les canaux : son détail sans la clé réservée aux identifiants. */
function withoutIdentifiers(alert: OperationalAlertNotification): OperationalAlertNotification {
  const details = Object.entries(alert.details).filter(
    ([key]) => key !== OPERATIONAL_ALERT_IDENTIFIERS_KEY,
  );
  return { ...alert, details: Object.fromEntries(details) };
}

type OperationalAlertRpcClient = {
  rpc(
    name: "claim_operational_alert_notifications",
    args: { p_limit: number; p_now: string },
  ): Promise<{
    data: OperationalAlertNotification[] | null;
    error: { message?: string } | null;
  }>;
  rpc(
    name: "complete_operational_alert_notification",
    args: {
      p_alert_key: string;
      p_error_message: string | null;
      p_notification_version: number;
      p_now: string;
      p_success: boolean;
    },
  ): Promise<{ data: null; error: { message?: string } | null }>;
};

type AlertDeliveryConfig =
  | {
      channel: "webhook";
      secret: string | null;
      url: string;
    }
  | {
      channel: "github_actions";
      ref: string;
      repository: string;
      token: string;
      workflow: string;
    };

/** Second channel: an email to the owner, through Resend. Present only when OPERATIONS_ALERT_EMAIL_TO is set. */
type AlertEmailConfig = {
  apiKey: string;
  from: string;
  to: string[];
};

export type OperationalAlertDeliverySummary = {
  /** The primary channel (webhook or GitHub Actions); `email` when it is the only one configured. */
  channel: AlertDeliveryConfig["channel"] | "email" | null;
  configured: boolean;
  claimed: number;
  delivered: number;
  failed: number;
  /** Only when the email channel is on: immediate emails sent and failed, alerts left to the morning digest. */
  email?: { sent: number; failed: number; deferred: number };
};

export async function deliverOperationalAlertNotifications({
  client = supabaseAdmin as unknown as OperationalAlertRpcClient,
  env = process.env,
  fetchImpl = fetch,
  now = new Date(),
  readReminders = readDailyReminders,
}: {
  client?: OperationalAlertRpcClient;
  env?: Pick<NodeJS.ProcessEnv, string>;
  fetchImpl?: typeof fetch;
  now?: Date;
  readReminders?: typeof readDailyReminders;
} = {}): Promise<OperationalAlertDeliverySummary> {
  const config = resolveOperationalAlertDeliveryConfig(env);
  const emailConfig = resolveOperationalAlertEmailConfig(env);
  if (!config && !emailConfig) {
    logDelivery("warn", {
      channel: null,
      configured: false,
      message: "No external operational alert channel is configured.",
    });
    return { channel: null, configured: false, claimed: 0, delivered: 0, failed: 0 };
  }
  const channel = config?.channel ?? "email";

  const timestamp = now.toISOString();
  const { data, error } = await client.rpc("claim_operational_alert_notifications", {
    p_limit: serverEnv(env).alerts.deliveryLimit,
    p_now: timestamp,
  });
  if (error) throw new Error(error.message || "Unable to claim operational alerts.");

  const alerts = (data ?? []).map(withoutIdentifiers);
  const reminders = emailConfig ? await remindersAmong(alerts, readReminders) : new Set<string>();
  let emailSent = 0;
  let emailFailed = 0;
  let emailDeferred = 0;
  const outcomes = await Promise.all(
    alerts.map(async (alert) => {
      const immediate = isImmediate(alert, reminders);
      // Both channels are tried, whatever the other does: the email is there for the day the primary one is
      // down. The notification succeeds on the primary channel when there is one (a failed email is logged
      // and never retried through it); the email alone decides when it is the only channel. An alert left to the
      // morning digest needs nothing more here: the digest reads the alerts themselves.
      const [primary, emailResult] = await Promise.allSettled([
        config ? dispatchOperationalAlert(config, alert, fetchImpl, env) : Promise.resolve(),
        emailConfig && immediate
          ? sendOperationalAlertEmail(emailConfig, alert, fetchImpl, env)
          : Promise.resolve(),
      ]);
      if (emailConfig) {
        if (!immediate) emailDeferred += 1;
        else if (emailResult.status === "fulfilled") emailSent += 1;
        else {
          emailFailed += 1;
          logDelivery("error", {
            alertKey: alert.alert_key,
            channel: "email",
            event: alert.event_type,
            severity: alert.severity,
            status: "failed",
            code: errorCode(emailResult.reason),
          });
        }
      }
      const decisive = config ? primary : emailResult;
      try {
        if (decisive.status === "rejected") throw decisive.reason;
        await completeDelivery(client, alert, true, null, timestamp);
        logDelivery("info", {
          alertKey: alert.alert_key,
          channel,
          event: alert.event_type,
          severity: alert.severity,
          status: "delivered",
        });
        return true;
      } catch (deliveryError) {
        // Le motif du prestataire se garde en base, pour l'administrateur ; le journal n'a que le code.
        const detail = sendFailureDetail(deliveryError, String(deliveryError));
        await completeDelivery(client, alert, false, detail, timestamp);
        logDelivery("error", {
          alertKey: alert.alert_key,
          channel,
          event: alert.event_type,
          severity: alert.severity,
          status: "failed",
          code: errorCode(deliveryError),
        });
        return false;
      }
    }),
  );

  const delivered = outcomes.filter(Boolean).length;
  return {
    channel,
    configured: true,
    claimed: alerts.length,
    delivered,
    failed: alerts.length - delivered,
    ...(emailConfig
      ? { email: { sent: emailSent, failed: emailFailed, deferred: emailDeferred } }
      : {}),
  };
}

/** Clés des simples rappels de 24 heures. Lecture en échec : aucun, l'email part tout de suite. */
async function remindersAmong(
  alerts: OperationalAlertNotification[],
  readReminders: typeof readDailyReminders,
): Promise<ReadonlySet<string>> {
  const keys = alerts
    .filter((alert) => alert.severity === "critical" && alert.event_type === "updated")
    .map((alert) => alert.alert_key);
  if (!keys.length) return new Set();
  try {
    return await readReminders(keys);
  } catch (error) {
    logDelivery("error", { channel: "email", status: "reminders_unread", code: errorCode(error) });
    return new Set();
  }
}

/**
 * The email channel: on only when OPERATIONS_ALERT_EMAIL_TO lists at least one valid address AND Resend is
 * configured (RESEND_API_KEY and ALERT_EMAIL_FROM, already used by the alert emails). No new secret.
 * Without the variable, nothing is sent and nothing is logged: the channel does not exist.
 */
export function resolveOperationalAlertEmailConfig(
  env: Pick<NodeJS.ProcessEnv, string>,
): AlertEmailConfig | null {
  const { alerts, email } = serverEnv(env);
  if (!alerts.emailTo) return null;
  const to = alerts.emailTo
    .split(",")
    .map((address) => address.trim())
    .filter((address) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(address))
    .slice(0, 3);
  if (to.length === 0 || !email.resendApiKey || !email.from) {
    logDelivery("warn", {
      channel: "email",
      configured: false,
      message:
        "OPERATIONS_ALERT_EMAIL_TO is set but the email channel is off: it needs a valid address, RESEND_API_KEY and ALERT_EMAIL_FROM.",
    });
    return null;
  }
  return { apiKey: email.resendApiKey, from: email.from, to };
}

/** Titre de l'email immédiat. Une fermeture n'y passe jamais : elle est dans le résumé du matin. */
const IMMEDIATE_TITLES: Record<
  Exclude<OperationalAlertNotification["event_type"], "resolved">,
  string
> = {
  opened: "Nouvelle alerte critique",
  updated: "Alerte critique en cours",
  escalated: "Alerte critique aggravée",
};

type ImmediateAlert = OperationalAlertNotification & {
  severity: "critical";
  event_type: keyof typeof IMMEDIATE_TITLES;
};

/**
 * L'email immédiat d'une alerte critique : ce qui ne va pas, où agir, puis le détail technique, sans secret. Le détail
 * arrive déjà sans la clé réservée aux identifiants (`deliverOperationalAlertNotifications`).
 */
export function buildOperationalAlertEmail(
  alert: ImmediateAlert,
  environment: string,
  { from, to }: Pick<AlertEmailConfig, "from"> & { to: string },
) {
  const { label, place } = describeOperationalAlert(alert.alert_key);
  const title = IMMEDIATE_TITLES[alert.event_type];
  const details = JSON.stringify(alert.details, null, 2).slice(0, 4_000);
  const subject = `[Immojudis] ${title} : ${label}`.slice(0, 200);
  const facts: Array<readonly [label: string, value: string]> = [
    ["Où agir", `administration, « ${place.label} »`],
    ["Première constatation", formatDateTime(alert.first_seen_at)],
    ["Dernière constatation", formatDateTime(alert.last_seen_at)],
    ["Environnement", environment],
    ["Référence", alert.alert_key],
  ];
  const notice =
    "La suite de cette alerte (toujours ouverte ou refermée) sera dans le résumé du matin.";
  const lines = [
    `${title} : ${label}`,
    "",
    ...facts.map(([name, value]) => `${name} : ${value}`),
    "",
    "Détail technique :",
    details,
    "",
    notice,
  ];
  return {
    from,
    to,
    subject,
    text: lines.join("\n"),
    // Email interne : le cadre commun sans pied (rien à se désinscrire d'une alerte d'exploitation).
    html: emailLayout({
      title: subject,
      preheader: `À voir dans ${place.label}, dernière constatation le ${formatDateTime(alert.last_seen_at)}`,
      content: [
        emailParagraph(`<strong>${escapeHtml(title)}</strong> : ${escapeHtml(label)}`),
        emailKeyValueRows(facts),
        emailParagraph("Détail technique :", { marginBottom: 8 }),
        emailPreformatted(details),
        emailParagraph(notice, { tone: "muted", size: "caption", marginBottom: 0 }),
      ].join(""),
      footer: null,
    }),
  };
}

/**
 * Règle de l'email immédiat : une alerte critique qui s'ouvre, s'aggrave ou le devient. Le reste (avertissements,
 * fermetures, rappel de 24 heures d'une critique déjà annoncée) attend le résumé du matin
 * (`operational-alert-digest.ts`), qui lit les alertes elles-mêmes et non cette file.
 */
function isImmediate(
  alert: OperationalAlertNotification,
  reminders: ReadonlySet<string>,
): alert is ImmediateAlert {
  return (
    alert.severity === "critical" &&
    alert.event_type !== "resolved" &&
    !(alert.event_type === "updated" && reminders.has(alert.alert_key))
  );
}

type NotifiedState = {
  notified_severity: string | null;
  notified_at: string | null;
  first_seen_at: string;
  reopened_at: string | null;
};

/** Notification `updated` d'une alerte déjà annoncée comme critique depuis son ouverture : un simple rappel. */
export function isDailyReminder(row: NotifiedState): boolean {
  return (
    row.notified_severity === "critical" &&
    row.notified_at !== null &&
    Date.parse(row.notified_at) >= Date.parse(row.reopened_at ?? row.first_seen_at)
  );
}

async function readDailyReminders(alertKeys: string[]): Promise<ReadonlySet<string>> {
  const { data, error } = await supabaseAdmin
    .from("operational_alerts")
    .select("alert_key,notified_severity,notified_at,first_seen_at,reopened_at")
    .in("alert_key", alertKeys);
  if (error) throw error;
  return new Set(data.filter(isDailyReminder).map((row) => row.alert_key));
}

async function sendOperationalAlertEmail(
  config: AlertEmailConfig,
  alert: ImmediateAlert,
  fetchImpl: typeof fetch,
  env: Pick<NodeJS.ProcessEnv, string>,
): Promise<void> {
  const environment = serverEnv(env).alerts.environment;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    for (const to of config.to) {
      await sendTrackedEmail({
        apiKey: config.apiKey,
        // Resend ignores a repeated key for 24 hours: a retried notification does not send the email twice.
        idempotencyKey:
          `immojudis-ops-alert-${alert.alert_key}-${alert.notification_version}-${to}`.slice(
            0,
            256,
          ),
        fetchImpl: (input, init) => fetchImpl(input, { ...init, signal: controller.signal }),
        message: buildOperationalAlertEmail(alert, environment, { from: config.from, to }),
        category: "operations",
        templateKey: "operations_incident",
      });
    }
  } finally {
    clearTimeout(timeout);
  }
}

export function resolveOperationalAlertDeliveryConfig(
  env: Pick<NodeJS.ProcessEnv, string>,
): AlertDeliveryConfig | null {
  const { alerts, pipeline } = serverEnv(env);
  const webhookUrl = alerts.webhookUrl;
  if (webhookUrl) {
    const url = new URL(webhookUrl);
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("OPERATIONS_ALERT_WEBHOOK_URL must be an HTTPS URL without credentials.");
    }
    return {
      channel: "webhook",
      url: url.toString(),
      secret: alerts.webhookSecret ?? null,
    };
  }

  const token = pipeline.githubToken;
  if (!token) return null;

  const repository = alerts.githubRepository;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error("Operational alert GitHub repository is invalid.");
  }

  return {
    channel: "github_actions",
    token,
    repository,
    workflow: alerts.githubWorkflow,
    ref: alerts.githubRef,
  };
}

async function dispatchOperationalAlert(
  config: AlertDeliveryConfig,
  alert: OperationalAlertNotification,
  fetchImpl: typeof fetch,
  env: Pick<NodeJS.ProcessEnv, string>,
): Promise<void> {
  const payload = operationalAlertPayload(alert, env);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);

  try {
    const response =
      config.channel === "webhook"
        ? await fetchImpl(config.url, {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
              ...(config.secret ? { Authorization: `Bearer ${config.secret}` } : {}),
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
          })
        : await fetchImpl(
            `https://api.github.com/repos/${config.repository}/actions/workflows/${encodeURIComponent(config.workflow)}/dispatches`,
            {
              method: "POST",
              headers: {
                Accept: "application/vnd.github+json",
                Authorization: `Bearer ${config.token}`,
                "Content-Type": "application/json",
                "User-Agent": "immojudis-operational-alerts/1.0",
                "X-GitHub-Api-Version": "2022-11-28",
              },
              body: JSON.stringify({
                ref: config.ref,
                inputs: {
                  alert_key: payload.alertKey.slice(0, 100),
                  category: payload.category.slice(0, 40),
                  severity: payload.severity,
                  event_type: payload.event,
                  // Pas de `details` (identifiants Stripe, de comptes…) : le workflow ne s'en sert plus
                  // et les entrées d'un déclenchement ne doivent rien porter de personnel.
                  first_seen_at: payload.firstSeenAt,
                  last_seen_at: payload.lastSeenAt,
                  resolved_at: payload.resolvedAt ?? "",
                  environment: payload.environment.slice(0, 40),
                },
              }),
              signal: controller.signal,
            },
          );

    if (!response.ok) {
      throw Object.assign(new Error(`External alert endpoint returned HTTP ${response.status}.`), {
        code: `http_${response.status}`,
      });
    }
  } finally {
    clearTimeout(timeout);
  }
}

function operationalAlertPayload(
  alert: OperationalAlertNotification,
  env: Pick<NodeJS.ProcessEnv, string>,
) {
  return {
    service: "immojudis",
    environment: serverEnv(env).alerts.environment,
    alertKey: alert.alert_key,
    category: alert.category,
    severity: alert.severity,
    event: alert.event_type,
    details: alert.details,
    firstSeenAt: alert.first_seen_at,
    lastSeenAt: alert.last_seen_at,
    resolvedAt: alert.resolved_at,
    notificationVersion: alert.notification_version,
  };
}

async function completeDelivery(
  client: OperationalAlertRpcClient,
  alert: OperationalAlertNotification,
  success: boolean,
  errorMessage: string | null,
  timestamp: string,
) {
  const { error } = await client.rpc("complete_operational_alert_notification", {
    p_alert_key: alert.alert_key,
    p_error_message: errorMessage,
    p_notification_version: alert.notification_version,
    p_now: timestamp,
    p_success: success,
  });
  if (error) throw new Error(error.message || "Unable to complete operational alert delivery.");
}

function logDelivery(level: "info" | "warn" | "error", fields: Record<string, unknown>) {
  const line = JSON.stringify({
    scope: "operational-alert-delivery",
    timestamp: new Date().toISOString(),
    ...fields,
  });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}
