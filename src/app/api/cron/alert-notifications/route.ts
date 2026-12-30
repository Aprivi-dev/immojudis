import {
  assertAlertNotificationDispatchComplete,
  dispatchDueAlertNotifications,
} from "@/lib/alert-notifications";
import { retryFailedCommercialConfirmations } from "@/lib/commercial-acceptance";
import { runMonitoredCron } from "@/lib/cron-jobs";
import { syncDeferredEmailAlert } from "@/lib/deferred-email-alert";
import { serverEnv } from "@/lib/env";

// Envois par lots (e-mails Resend un à un) : même plafond que `smart-alerts`, qui les prépare.
// Next.js veut un littéral ici.
export const maxDuration = 300;
/** Marge sous `maxDuration` : le dernier compte commencé finit, et le passage s'enregistre. */
const SENDING_BUDGET_MS = 240_000;

export async function GET(request: Request) {
  // Pris une seule fois : une reprise du passage après une panne passagère n'a pas plus de temps.
  const deadline = Date.now() + SENDING_BUDGET_MS;
  return runMonitoredCron(request, "alert-notifications", async () => {
    const { batchLimits } = serverEnv();
    const [alerts, commercialConfirmations] = await Promise.all([
      dispatchDueAlertNotifications({ limit: batchLimits.alertNotifications, deadline }),
      retryFailedCommercialConfirmations({ limit: batchLimits.commercialConfirmations }),
    ]);
    if (alerts.emailDeferredAccountCount > 0 || alerts.emailLeftInQueueCount === 0) {
      await syncDeferredEmailAlert("alert-notifications", alerts.emailDeferredAccountCount);
    }
    if (commercialConfirmations.deferredCount > 0 || commercialConfirmations.allSent) {
      await syncDeferredEmailAlert(
        "commercial-confirmations",
        commercialConfirmations.deferredCount,
      );
    }
    // Les notifications dans l'application et les confirmations sont déjà parties : un e-mail
    // manquant ou en échec fait échouer le passage (le rattrapage reprend les envois en file).
    assertAlertNotificationDispatchComplete(alerts);
    // Le rapport est journalisé : des nombres, jamais les notifications des comptes.
    const { notifications: _published, ...counts } = alerts;
    return { ...counts, commercialConfirmations };
  });
}
