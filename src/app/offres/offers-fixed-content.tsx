import "server-only";
import type { ReactNode } from "react";
import { ceilingTermWithScopeText } from "@/lib/fee-regime-labels";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { PLAN_LIMITS } from "@/lib/plan-limits";
import { FREE_ANALYSIS_FEATURE } from "@/lib/sale-unlock-visitor-texts";

/*
 * Les contenus de /offres qui ne dépendent ni du compte, ni de l'essai, ni de l'état de la
 * souscription : seulement des régimes de frais ouverts, connus du serveur. Ils sont calculés et
 * rendus par `page.tsx`, puis passés au composant client `OffersPage` : leurs textes ne partent
 * pas dans le JavaScript de la page. Ce qui dépend du navigateur reste dans `OffersPage`.
 */

const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

export type OffersFixedContent = {
  /**
   * Régimes de frais ouverts pour lesquels ces contenus sont calculés ; absent : tous ceux dont les
   * règles sont définies. Les textes que `OffersPage` calcule (comparatif, description d'Analyse,
   * FAQ) les reprennent d'ici : la page ne peut pas mêler deux jeux de régimes.
   */
  openFeeRegimes?: readonly FeeRegimeKey[];
  discoveryFeatures: readonly string[];
  analysisFeatures: readonly string[];
  /** Sous le comparatif : d'où viennent les scénarios et les statistiques. */
  comparisonNote: ReactNode;
  /** En bas de page : les estimations ne sont pas un conseil. */
  disclaimer: ReactNode;
};

/** Le terme du plafond (« enchère plafond », « offre plafond ») suit les régimes ouverts. */
export function offersFixedContent(open?: readonly FeeRegimeKey[]): OffersFixedContent {
  return {
    openFeeRegimes: open,
    discoveryFeatures: [
      FREE_ANALYSIS_FEATURE,
      "Fiches complètes : adresse, photos, description, occupation, visites et contact",
      `Une alerte avec un email récapitulatif par semaine, ${PLAN_LIMITS.decouverte.favoriteSales} favoris`,
      "Simulateur de financement, risques de la commune et annuaire des avocats",
    ],
    analysisFeatures: [
      `${capitalized(ceilingTermWithScopeText(open))} chiffrée : travaux, libération, portage et tous les frais`,
      "Estimation détaillée et ventes comparables",
      "Pièces du dossier et leur lecture, pour les ventes qui en comportent",
      "Historique de la vente, quand il existe",
      `Jusqu’à ${PLAN_LIMITS.analyse.watchedZones} alertes avec email quotidien, favoris illimités`,
      "Suivi des changements de vos favoris",
      "Statistiques des tribunaux, quand l’historique est suffisant ; rapport PDF et export CSV",
    ],
    comparisonNote: <ComparisonNote />,
    disclaimer: <Disclaimer />,
  };
}

function ComparisonNote() {
  return (
    <p className="mt-8 max-w-[90ch] text-note leading-relaxed text-ink-soft">
      Les scénarios d’enchères s’appuient sur les adjudications des trois dernières années publiées
      par Licitor (source tierce, non officielle) et sur les prix DVF ; les statistiques de prix
      d’adjudication portent sur la période publiée indiquée sur la fiche. Ils ne sont affichés que
      pour les tribunaux disposant d’assez de ventes comparables ; la fiche indique quand ce n’est
      pas le cas. Ils décrivent le passé et ne prédisent pas le prix final. Les analyses dépendent
      aussi des informations et des pièces disponibles pour chaque vente. Vérifiez le contenu de la
      fiche avant de décider.
    </p>
  );
}

function Disclaimer() {
  return (
    <p className="mt-6 max-w-[90ch] text-note leading-relaxed text-ink-soft">
      Les estimations et simulations sont des aides à la décision : elles ne constituent ni une
      expertise, ni un conseil juridique ou financier.
    </p>
  );
}
