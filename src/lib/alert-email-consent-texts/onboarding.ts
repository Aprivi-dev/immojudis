/**
 * Case de l'email récapitulatif de la première alerte, à la dernière étape de l'accueil du compte
 * (`InvestorOnboarding`), sous la case qui crée l'alerte : essai en cours (alerte quotidienne) ou non
 * (hebdomadaire). Le texte et sa version changent ensemble (voir `alert-email-consent-texts.ts`).
 */
export const ONBOARDING_ALERT_EMAIL_CONSENT_TEXTS = {
  trial: {
    version: "2026-12-15.9",
    label:
      "Recevoir aussi un email récapitulatif (un par jour pendant votre essai, puis chaque semaine)",
    help: "Facultatif. En cochant cette case, vous acceptez de recevoir par email un récapitulatif des nouvelles ventes correspondant à ces critères, seulement s’il y en a : au plus un par jour pendant votre essai, puis au plus un par semaine, le lundi, quand votre compte repasse en Découverte. Vous pourrez le désactiver à tout moment depuis votre compte ou par le lien de désinscription de chaque email.",
  },
  weekly: {
    version: "2026-12-15.10",
    label: "Recevoir aussi un email récapitulatif (un par semaine)",
    help: "Facultatif. En cochant cette case, vous acceptez de recevoir par email un récapitulatif des nouvelles ventes correspondant à ces critères, seulement s’il y en a : au plus un par semaine, le lundi. Vous pourrez le désactiver à tout moment depuis votre compte ou par le lien de désinscription de chaque email.",
  },
} as const;
