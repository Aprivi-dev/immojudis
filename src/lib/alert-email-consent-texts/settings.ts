/**
 * Case décochée des réglages (`AlertEmailRecapToggle` : cloche des notifications, « Mon compte ») :
 * compte gratuit ou offre Analyse. Le texte et sa version changent ensemble (voir
 * `alert-email-consent-texts.ts`).
 */
export const SETTINGS_ALERT_EMAIL_CONSENT_TEXTS = {
  weekly: {
    version: "2026-12-15.7",
    label: "Alertes email",
    help: "Cochez pour recevoir un email récapitulatif chaque semaine",
  },
  analysis: {
    version: "2026-12-15.8",
    label: "Alertes email",
    help: "Notifications dans l’application uniquement",
  },
} as const;
