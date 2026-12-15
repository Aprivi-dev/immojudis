/**
 * Case de l'alerte d'un secteur (`SectorAlertForm`) : offre Analyse (un récapitulatif par jour) ou
 * compte gratuit (un par semaine). Le texte et sa version changent ensemble (voir
 * `alert-email-consent-texts.ts`).
 */
export const SECTOR_ALERT_EMAIL_CONSENT_TEXTS = {
  daily: {
    version: "2026-12-15.5",
    label: "Recevoir aussi un email récapitulatif (un par jour)",
    help: "Facultatif. Vous pouvez le désactiver à tout moment depuis votre compte ou le lien de désinscription de chaque email.",
  },
  weekly: {
    version: "2026-12-15.6",
    label: "Recevoir aussi un email récapitulatif (un par semaine)",
    help: "Facultatif. Vous pouvez le désactiver à tout moment depuis votre compte ou le lien de désinscription de chaque email.",
  },
} as const;
