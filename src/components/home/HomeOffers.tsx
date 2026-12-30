"use client";

import Link from "next/link";
import { OfferOpeningRequest } from "@/components/OfferOpeningRequestLazy";
import { useAnalysisCheckoutOpen } from "@/hooks/use-analysis-checkout-open";
import { useAuth } from "@/hooks/use-auth";
import { useLaunchOffer } from "@/hooks/use-launch-offer";
import { ANALYSIS_TRIAL_DAYS } from "@/lib/analysis-offer";
import { launchOfferText } from "@/lib/launch-offer";
import { PLAN_LIMITS } from "@/lib/plan-limits";
import { FREE_ANALYSIS_FEATURE } from "@/lib/sale-unlock-visitor-texts";
import { HomeSignupLink } from "./HomeActions";
import styles from "./HomePage.module.css";

const DISCOVERY_FEATURES = [
  "Les ventes, sur la carte et en liste",
  "Les informations essentielles de chaque vente",
  FREE_ANALYSIS_FEATURE,
  `Jusqu’à ${PLAN_LIMITS.decouverte.favoriteSales} favoris`,
] as const;

/**
 * Première ligne de la carte Analyse : la description de l'offre sur /offres
 * (`analysisOfferDescription`), pour les régimes ouverts par défaut. Écrite en toutes lettres pour
 * que l'accueil n'embarque pas le calcul des termes ; `HomeOffers.test.tsx` vérifie qu'elle reste
 * égale à ce calcul.
 */
export const DEFAULT_HOME_CEILING_FEATURE =
  "Le plafond des ventes au tribunal ou chez le notaire, avant de choisir celles qui méritent une visite.";

const analysisFeatures = (ceilingFeature: string) =>
  [
    ceilingFeature,
    "Estimation et comparables",
    "Pièces et risques, selon la vente",
    "Simulation ajustable",
  ] as const;

function Features({ items }: { items: readonly string[] }) {
  return (
    <ul className={styles.ruledList}>
      {items.map((feature) => (
        <li key={feature}>{feature}</li>
      ))}
    </ul>
  );
}

/**
 * Les deux offres, Découverte et Analyse. Le tarif de l'offre Analyse n'y figure pas (décision du
 * 25/10/2026) : il est sur /offres, et présenté avant toute souscription. L'inscription est sous
 * Découverte ; Analyse garde son lien vers /offres, ou la demande d'ouverture quand ni essai ni
 * souscription ne sont ouverts.
 */
export function HomeOffers({
  ceilingFeature = DEFAULT_HOME_CEILING_FEATURE,
}: {
  /**
   * Première ligne de la carte Analyse, composée par la page serveur avec les régimes de frais
   * ouverts (`analysisOfferDescription`) ; absent : le texte des régimes ouverts par défaut.
   */
  ceilingFeature?: string;
} = {}) {
  const checkoutOpen = useAnalysisCheckoutOpen();
  const { user } = useAuth();
  const trialOpen = useLaunchOffer().active;

  return (
    <section id="offres" className={styles.section} aria-labelledby="offers-title">
      <h2 id="offers-title">Offres</h2>
      <div className={styles.offers}>
        <article>
          <h3>Découverte</h3>
          <p className={styles.offerPrice}>0&nbsp;€, sans limite de durée.</p>
          <Features items={DISCOVERY_FEATURES} />
          <HomeSignupLink className={styles.button}>Créer un compte</HomeSignupLink>
          {trialOpen && !user ? (
            <p className={styles.note}>Rien n’est prélevé à la fin de l’essai.</p>
          ) : null}
        </article>
        <article>
          <h3>Analyse</h3>
          <p className={styles.offerPrice}>
            {trialOpen
              ? `${ANALYSIS_TRIAL_DAYS} jours offerts.`
              : "Sur abonnement, résiliable depuis votre compte."}
          </p>
          <Features items={analysisFeatures(ceilingFeature)} />
          {trialOpen ? (
            <p className={styles.note} data-testid="home-launch-offer">
              {launchOfferText(user ? "account" : "visitor")}
            </p>
          ) : checkoutOpen === true ? (
            <p className={styles.note}>
              Abonnement mensuel prélevé automatiquement chaque mois jusqu’à sa résiliation.
            </p>
          ) : checkoutOpen === false ? (
            <p className={styles.note}>Abonnement bientôt disponible.</p>
          ) : null}
          {!trialOpen && checkoutOpen === false ? (
            // Ni essai ni souscription : la carte propose la demande d'information.
            <OfferOpeningRequest source="home_page" primary className="mt-2" />
          ) : trialOpen && !user ? null : (
            <Link href="/offres" className={styles.buttonOutline}>
              Voir le tarif et les conditions
            </Link>
          )}
        </article>
      </div>
    </section>
  );
}
