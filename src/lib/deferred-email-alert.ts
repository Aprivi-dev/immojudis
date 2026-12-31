import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { errorCode } from "@/lib/log-error-code";

/** Envois qui peuvent être reportés ; libellés dans `operational-alert-labels.ts`. */
export const DEFERRED_EMAIL_JOBS = [
  "alert-notifications",
  "sale-reminders",
  "sale-results",
  "sale-completions",
  "weekly-digest",
  "trial-end-email",
  "onboarding-email",
  "privacy-requests",
  "commercial-confirmations",
] as const;
type DeferredEmailJob = (typeof DEFERRED_EMAIL_JOBS)[number];

/**
 * Alerte d'exploitation `emails.deferred.<envoi>` : ouverte tant qu'un passage laisse des emails à un passage suivant
 * (limite du prestataire, réserve, temps imparti), refermée par le premier passage qui n'en laisse plus. Un
 * avertissement : il n'interrompt personne et paraît dans le résumé du matin. Son détail est un nombre, jamais un
 * compte ni une adresse.
 *
 * Mêmes états que `app_private.sync_operational_alert`, que l'application ne peut pas appeler ; sans son délai de
 * deux heures avant fermeture, inutile à un passage par jour. Au mieux : une écriture en échec est journalisée et
 * ne fait pas échouer l'envoi.
 */
export async function syncDeferredEmailAlert(
  job: DeferredEmailJob,
  deferredCount: number,
  now = new Date(),
): Promise<void> {
  const alertKey = `emails.deferred.${job}`;
  try {
    const { data: current, error } = await alerts()
      .select("status,occurrence_count,notification_version")
      .eq("alert_key", alertKey)
      .maybeSingle();
    if (error) throw error;
    const write = alertWrite(alertKey, current, deferredCount, now.toISOString());
    if (!write) return;
    const { error: writeError } = await write;
    if (writeError) throw writeError;
  } catch (error) {
    console.error(
      JSON.stringify({
        scope: "deferred-email-alert",
        level: "error",
        job,
        code: errorCode(error),
      }),
    );
  }
}

const alerts = () => supabaseAdmin.from("operational_alerts");

function alertWrite(
  alertKey: string,
  current: { status: string; occurrence_count: number; notification_version: number } | null,
  deferredCount: number,
  at: string,
) {
  const wasOpen = current?.status === "open";
  const isOpen = deferredCount > 0;
  if (!wasOpen && !isOpen) return null;

  const details = { deferred_count: deferredCount };
  /** Ouverture ou fermeture à annoncer : la remise des alertes prend les lignes `pending`. */
  const announce = (event: "opened" | "resolved") => ({
    notification_event: event,
    notification_status: "pending",
    notification_version: (current?.notification_version ?? 0) + 1,
    notification_attempt_count: 0,
    notification_next_attempt_at: at,
    notification_claimed_at: null,
    notification_error: null,
  });

  if (!current) {
    return alerts().insert({
      alert_key: alertKey,
      category: "cron",
      severity: "warning",
      status: "open",
      details,
      occurrence_count: 1,
      first_seen_at: at,
      last_seen_at: at,
      ...announce("opened"),
    });
  }
  if (!isOpen) {
    return alerts()
      .update({ status: "resolved", resolved_at: at, last_seen_at: at, ...announce("resolved") })
      .eq("alert_key", alertKey);
  }
  return alerts()
    .update({
      status: "open",
      details,
      occurrence_count: current.occurrence_count + 1,
      last_seen_at: at,
      ...(wasOpen ? {} : { reopened_at: at, resolved_at: null, ...announce("opened") }),
    })
    .eq("alert_key", alertKey);
}
