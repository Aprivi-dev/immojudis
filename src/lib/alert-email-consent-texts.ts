// Sans zod ni import serveur. Chaque écran importe seulement ses textes (`alert-email-consent-texts/*`) :
// un module unique les ferait tous charger par chaque écran. Ce module-ci réunit les versions pour la
// route serveur (`notification-preferences.ts`) et la création d'une alerte en attente.
import { ONBOARDING_ALERT_EMAIL_CONSENT_TEXTS } from "./alert-email-consent-texts/onboarding";
import { SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS } from "./alert-email-consent-texts/save-search";
import { SECTOR_ALERT_EMAIL_CONSENT_TEXTS } from "./alert-email-consent-texts/sector-alert";
import { SETTINGS_ALERT_EMAIL_CONSENT_TEXTS } from "./alert-email-consent-texts/settings";

/**
 * Textes de la case de consentement aux alertes par email, par écran et par variante affichée, chacun
 * avec sa version. La version envoyée avec le consentement désigne le texte réellement vu ; elle est
 * conservée avec la date du consentement (`alert_email_consent_text_version`).
 *
 * Le texte et sa version changent ensemble : changer un texte, même sa ponctuation, demande une
 * nouvelle version (`alert-email-consent-texts.test.ts` garde l'empreinte de chaque texte publié).
 * Les versions sont uniques : la colonne ne dit pas de quel écran vient le consentement.
 */
export const ALERT_EMAIL_CONSENT_TEXTS_BY_SCREEN = {
  onboarding: ONBOARDING_ALERT_EMAIL_CONSENT_TEXTS,
  saveSearch: SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS,
  sectorAlert: SECTOR_ALERT_EMAIL_CONSENT_TEXTS,
  settings: SETTINGS_ALERT_EMAIL_CONSENT_TEXTS,
} as const satisfies Record<
  string,
  Record<string, { version: string; intro?: string; label: string; help: string }>
>;

type TextsByScreen = typeof ALERT_EMAIL_CONSENT_TEXTS_BY_SCREEN;
type AlertEmailConsentText = {
  [Screen in keyof TextsByScreen]: TextsByScreen[Screen][keyof TextsByScreen[Screen]];
}[keyof TextsByScreen];
export type AlertEmailConsentTextVersion = AlertEmailConsentText["version"];

/** Seules versions acceptées avec un consentement (route des préférences, demande d'alerte gardée). */
export const ALERT_EMAIL_CONSENT_TEXT_VERSIONS = Object.values(ALERT_EMAIL_CONSENT_TEXTS_BY_SCREEN)
  .flatMap((screen): AlertEmailConsentText[] => Object.values(screen))
  .map((text) => text.version) as [AlertEmailConsentTextVersion, ...AlertEmailConsentTextVersion[]];

export function isAlertEmailConsentTextVersion(
  value: unknown,
): value is AlertEmailConsentTextVersion {
  return (ALERT_EMAIL_CONSENT_TEXT_VERSIONS as readonly unknown[]).includes(value);
}
