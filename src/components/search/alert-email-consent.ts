import type { QueryClient } from "@tanstack/react-query";
import type { AlertEmailConsentTextVersion } from "@/lib/alert-email-consent-texts";
import { updateNotificationPreferences } from "@/lib/client-api";
import * as queryKeys from "@/lib/query-keys";

/**
 * Records the explicit, unticked-by-default consent given while creating an alert
 * (« Recevoir un email récapitulatif chaque semaine »). The alert is already saved when this
 * runs, so a failure must not undo it: it returns `false` and the caller says so. `textVersion` is
 * the version of the checkbox text the person accepted.
 */
export async function enableAlertEmailRecap(
  queryClient: QueryClient,
  userId: string,
  textVersion: AlertEmailConsentTextVersion,
): Promise<boolean> {
  try {
    await updateNotificationPreferences({
      alertEmailEnabled: true,
      alertEmailConsentTextVersion: textVersion,
      consentSource: "alert_creation",
    });
    void queryClient.invalidateQueries({ queryKey: queryKeys.notificationPreferences(userId) });
    return true;
  } catch {
    return false;
  }
}
