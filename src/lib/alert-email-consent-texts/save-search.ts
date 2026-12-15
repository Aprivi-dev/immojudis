/** Phrase d'ouverture de la fenêtre de création d'alerte, au-dessus de la case. */
const INTRO =
  "Les nouvelles ventes qui correspondent à cette recherche apparaissent dans vos alertes. Vous pouvez aussi les recevoir dans un seul email récapitulatif.";

/**
 * Case de la fenêtre de création d'alerte du catalogue (`SaveSearchButton`), selon la fréquence
 * choisie. Le texte et sa version changent ensemble (voir `alert-email-consent-texts.ts`).
 */
export const SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS = {
  daily: {
    version: "2026-12-15.3",
    intro: INTRO,
    label: "Recevoir un email récapitulatif chaque jour",
    help: "Facultatif. Vous pouvez vous désinscrire à tout moment.",
  },
  weekly: {
    version: "2026-12-15.4",
    intro: INTRO,
    label: "Recevoir un email récapitulatif chaque semaine",
    help: "Facultatif. Vous pouvez vous désinscrire à tout moment.",
  },
} as const;
