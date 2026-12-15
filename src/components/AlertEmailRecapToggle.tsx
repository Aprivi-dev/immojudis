import { useHasAnalysisAccess } from "@/hooks/use-has-analysis-access";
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
    saved: () => "Préférences mises à jour",
    failed: "Préférences impossibles",
  });

  // Le texte de la case décochée et la version envoyée avec le consentement viennent du même objet.
  const consentText = hasAnalysisAccess
    ? SETTINGS_ALERT_EMAIL_CONSENT_TEXTS.analysis
    : SETTINGS_ALERT_EMAIL_CONSENT_TEXTS.weekly;

  return (
    <label className={className}>
      <span>
        <span className="block font-semibold text-foreground">{consentText.label}</span>
        <span className="block text-xs text-muted-foreground">
          {emailEnabled
            ? hasAnalysisAccess
              ? "Consentement actif"
              : "Consentement actif : un email récapitulatif par semaine"
            : consentText.help}
        </span>
      </span>
      <input
        type="checkbox"
        checked={emailEnabled}
        disabled={preferencesQuery.isLoading || preferencesMutation.isPending}
        onChange={(event) =>
          preferencesMutation.mutate(
            event.target.checked
              ? {
                  alertEmailEnabled: true,
                  alertEmailConsentTextVersion: consentText.version,
                  consentSource: "settings",
                }
              : { alertEmailEnabled: false, consentSource: "settings" },
          )
        }
        className="h-4 w-4 accent-[var(--gold)]"
      />
    </label>
  );
}
