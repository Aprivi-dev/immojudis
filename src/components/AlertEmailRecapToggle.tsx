import { useHasAnalysisAccess } from "@/hooks/use-has-analysis-access";
import { SettingToggle } from "@/components/SettingToggle";
import { useNotificationPreferenceToggle } from "@/hooks/use-notification-preference-toggle";
import { useNotificationPreferencesQuery } from "@/hooks/use-notification-preferences";
import { SETTINGS_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/settings";

/**
 * Interrupteur de l'email récapitulatif des alertes, partagé par la cloche des notifications et
 * la page « Mon compte ». Jamais pré-coché : le consentement est explicite et horodaté côté
 * serveur. Un compte gratuit reçoit un récapitulatif par semaine, l'offre Analyse un par jour.
 */
export function AlertEmailRecapToggle({
  userId,
  className,
}: {
  userId: string;
  /** Mise en forme du conteneur (la cloche et la page de compte n'ont pas la même). */
  className: string;
}) {
  const hasAnalysisAccess = useHasAnalysisAccess(userId) === true;
  const preferencesQuery = useNotificationPreferencesQuery(userId);
  const emailEnabled = preferencesQuery.data?.preferences.alertEmailEnabled ?? false;
  const preferencesMutation = useNotificationPreferenceToggle(userId, {
    saved: (update) =>
      update.alertEmailEnabled ? "Alertes email activées" : "Alertes email désactivées",
    failed: "Alertes email : enregistrement impossible",
  });

  const consentText = hasAnalysisAccess
    ? SETTINGS_ALERT_EMAIL_CONSENT_TEXTS.analysis
    : SETTINGS_ALERT_EMAIL_CONSENT_TEXTS.weekly;

  return (
    <SettingToggle
      className={className}
      name="Alertes email"
      preferences={preferencesQuery}
      offered
      checked={emailEnabled}
      busy={preferencesMutation.isPending}
      onChange={(checked) =>
        preferencesMutation.mutate(
          checked
            ? {
                alertEmailEnabled: true,
                alertEmailConsentTextVersion: consentText.version,
                consentSource: "settings",
              }
            : { alertEmailEnabled: false, consentSource: "settings" },
        )
      }
    >
      <span className="block font-semibold">{consentText.label}</span>
      <span className="mt-1 block text-sm text-ink-soft">
        {emailEnabled
          ? `Activées : un email récapitulatif par ${hasAnalysisAccess ? "jour" : "semaine"}`
          : consentText.help}
      </span>
    </SettingToggle>
  );
}
