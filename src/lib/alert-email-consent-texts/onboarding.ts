/**
 * Case de la première alerte, à la dernière étape de l'accueil du compte (`InvestorOnboarding`) :
 * essai en cours (alerte quotidienne) ou non (hebdomadaire). Le texte et sa version changent ensemble
 * (voir `alert-email-consent-texts.ts`).
 */
export const ONBOARDING_ALERT_EMAIL_CONSENT_TEXTS = {
  trial: {
    version: "2026-12-15.1",
    label:
      "Créer ma première alerte avec ces critères (un email par jour pendant votre essai, puis chaque semaine)",
    help: "Facultatif. En cochant cette case, vous acceptez de recevoir par email un récapitulatif des nouvelles ventes correspondant à ces critères, seulement s’il y en a : au plus un par jour pendant votre essai, puis au plus un par semaine, le lundi, quand votre compte repasse en Découverte. Vous pourrez le désactiver à tout moment depuis votre compte ou par le lien de désinscription de chaque email.",
  },
  weekly: {
    version: "2026-12-15.2",
    label: "Créer ma première alerte avec ces critères (un email récapitulatif par semaine)",
    help: "Facultatif. En cochant cette case, vous acceptez de recevoir par email un récapitulatif hebdomadaire des nouvelles ventes correspondant à ces critères. Vous pourrez le désactiver à tout moment depuis votre compte ou le lien de désinscription de chaque email.",
  },
} as const;
