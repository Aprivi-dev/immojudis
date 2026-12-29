/**
 * Textes de l'essai gratuit de l'offre Analyse : ceux de l'accueil, affichés quand l'essai à
 * l'inscription est ouvert (`readLaunchOfferState`), et ceux d'un compte dont l'administrateur a
 * prolongé l'essai (Mon compte, catalogue, email de fin d'essai). Module pur, sans import serveur.
 *
 * L'interrupteur seul ne dit pas si un compte connecté est en essai : `LAUNCH_OFFER_ACCOUNT_TEXT`
 * énonce donc la règle, et seuls les écrans qui lisent les droits du compte
 * (`PlanEntitlements.trialEndsAt` / `trialEndedAt`) disent « jusqu'au … » ou « votre essai est
 * terminé ».
 */

import { ANALYSIS_TRIAL_DAYS } from "@/lib/analysis-offer";

/**
 * Sous le bouton d'inscription de l'accueil, pendant l'essai. « Toutes les ventes ouvertes » :
 * l'offre Analyse n'a pas de limite de déblocages (`PLAN_LIMITS.analyse.saleUnlocks`, vérifié par
 * `launch-offer.test.ts`).
 */
export const HOME_TRIAL_NOTE = `${ANALYSIS_TRIAL_DAYS} jours d’offre Analyse, sans carte bancaire : toutes les ventes ouvertes, puis retour au compte gratuit.`;

/**
 * Règles de l'essai, écrites en toutes lettres dans l'article « Essai gratuit à l'inscription » des
 * CGV (`src/routes/conditions-generales.tsx`, texte ancré par empreinte).
 *
 * La fin de l'essai : retour à Découverte, offre payante ensuite, retrait anticipé limité.
 */
const TRIAL_END_RULES =
  "À son terme, votre compte revient à l’offre Découverte, gratuite et sans limite de durée : rien ne devient payant automatiquement. L’offre Analyse est ensuite proposée sur abonnement payant ; son tarif figure sur la page Offres. L’essai peut être retiré plus tôt, sans préavis, en cas d’abus ou d’impératif technique ou juridique.";

export const LAUNCH_OFFER_DURATION_TEXT = `L’essai commence à la confirmation de votre adresse email, dure ${ANALYSIS_TRIAL_DAYS} jours et n’est proposé qu’une fois par personne. ${TRIAL_END_RULES}`;

/** Ce que deviennent les données à la fin de l'essai. */
export const LAUNCH_OFFER_DATA_TEXT =
  "Vos données (favoris, alertes, rapports enregistrés) restent conservées tant que votre compte existe et dans les durées de la politique de confidentialité. Elles redeviennent accessibles avec l’offre Analyse.";

/**
 * Mention à un compte connecté : la règle de l'essai, vraie que le compte soit en essai, après son
 * essai ou sans droit à l'essai. Son état à lui est dans Mon compte (`signupTrialStatusText`).
 */
export const LAUNCH_OFFER_ACCOUNT_TEXT = `Essai gratuit : le premier compte confirmé de chaque personne bénéficie de l’offre Analyse pendant ${ANALYSIS_TRIAL_DAYS} jours à compter de la confirmation de son adresse email, sans carte bancaire. ${TRIAL_END_RULES}`;

/** Mention à un visiteur non connecté (appels à l'inscription). */
export const LAUNCH_OFFER_VISITOR_TEXT = `Inscrivez-vous gratuitement : une fois votre adresse email confirmée, votre compte bénéficie de l’offre Analyse pendant ${ANALYSIS_TRIAL_DAYS} jours (un essai par personne), sans carte bancaire. ${TRIAL_END_RULES}`;

let trialDateFormat: Intl.DateTimeFormat | null = null;

/**
 * « 1er novembre 2026 à 14 h 05 », heure de Paris : copie de `formatDateTime` (`format/dates.ts`), y
 * compris sa règle du « 1er » et son heure « 14 h 05 » (le test vérifie l'égalité). Copie gardée exprès : y importer
 * `format/dates` change le découpage de Turbopack et alourdit le JavaScript client total d'environ
 * 69 ko (mesuré le 13/11/2026).
 */
export function signupTrialDateLabel(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  trialDateFormat ??= new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Paris",
  });
  return trialDateFormat
    .formatToParts(time)
    .map(({ type, value }) => {
      if (type === "day" && value === "1") return "1er";
      if (type === "hour") return String(Number(value));
      if (type === "literal" && value === ":") return " h ";
      return value;
    })
    .join("");
}

/**
 * État de l'essai d'un compte dont on connaît les droits (Mon compte) : en cours jusqu'à telle date,
 * terminé ou prolongé par l'administrateur. `null` quand le compte n'a pas d'essai connu (abonné,
 * état non lu).
 */
export function signupTrialStatusText({
  trialEndsAt,
  trialEndedAt,
  trialExtension,
}: {
  trialEndsAt?: string | null;
  trialEndedAt?: string | null;
  /** L'essai a été prolongé par l'administrateur : `trialEndsAt` est la fin de la prolongation. */
  trialExtension?: boolean;
}): string | null {
  if (trialEndsAt && trialExtension) {
    return `Essai gratuit prolongé jusqu’au ${signupTrialDateLabel(trialEndsAt)} ; rien ne devient payant automatiquement. À son terme, votre compte revient à l’offre Découverte, gratuite.`;
  }
  if (trialEndsAt) {
    return `Essai gratuit de l’offre Analyse jusqu’au ${signupTrialDateLabel(trialEndsAt)}. À son terme, votre compte revient à l’offre Découverte, gratuite : rien ne devient payant automatiquement.`;
  }
  if (trialEndedAt) {
    return `Votre essai gratuit de l’offre Analyse s’est terminé le ${signupTrialDateLabel(trialEndedAt)} : votre compte est revenu à l’offre Découverte. Pour continuer avec l’offre Analyse, il faudra y souscrire ; l’état de l’abonnement est indiqué ci-dessous.`;
  }
  return null;
}

export type LaunchOfferAudience = "account" | "visitor";

/** La mention qui convient : compte connecté ou visiteur. */
export function launchOfferText(audience: LaunchOfferAudience): string {
  return audience === "account" ? LAUNCH_OFFER_ACCOUNT_TEXT : LAUNCH_OFFER_VISITOR_TEXT;
}
