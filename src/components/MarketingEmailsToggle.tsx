import { SettingToggle } from "@/components/SettingToggle";
import { useNotificationPreferenceToggle } from "@/hooks/use-notification-preference-toggle";
import {
  consentOffered,
  useNotificationPreferencesQuery,
} from "@/hooks/use-notification-preferences";
import { MARKETING_EMAILS_CONSENT_TEXT } from "@/lib/marketing-emails-consent";

/**
 * Réglage « Nouveautés et offres » de `/compte` (Notifications), sur le modèle de
 * `WeeklyDigestToggle` : consentement distinct de tous les autres (prospection commerciale), jamais
 * pré-coché, retirable à tout moment. Le texte est celui de la case de `/bienvenue`
 * (`MARKETING_EMAILS_CONSENT_TEXT`).
 *
 * Proposé seulement si `MARKETING_EMAILS_MODE` l'ouvre à cette personne (`marketingEmailsAvailable`) :
 * on ne recueille pas de consentement pour un envoi qui n'a pas lieu. Une personne qui a déjà consenti
 * le voit toujours, pour pouvoir retirer son accord.
 */
export function MarketingEmailsToggle({
  userId,
  className,
}: {
  userId: string;
  className: string;
}) {
  const preferencesQuery = useNotificationPreferencesQuery(userId);
  const mutation = useNotificationPreferenceToggle(userId, {
    saved: (update) =>
      update.marketingEmailsEnabled
        ? "Nouveautés et offres activées"
        : "Nouveautés et offres désactivées",
    failed: "Nouveautés et offres : enregistrement impossible",
  });

  const data = preferencesQuery.data;
  const enabled = data?.preferences.marketingEmailsEnabled ?? false;
  const available = data?.marketingEmailsAvailable;

  return (
    <SettingToggle
      className={className}
      name="Nouveautés et offres"
      preferences={preferencesQuery}
      offered={consentOffered(available, enabled)}
      checked={enabled}
      busy={mutation.isPending}
      onChange={(checked) =>
        mutation.mutate({ marketingEmailsEnabled: checked, consentSource: "settings" })
      }
    >
      <span className="block font-semibold">Nouveautés et offres</span>
      <span className="block">{MARKETING_EMAILS_CONSENT_TEXT}</span>
    </SettingToggle>
  );
}
