import "server-only";
import type { ReactNode } from "react";
import { PointStrip } from "@/components/PointStrip";
import type { TermeKey } from "@/components/ceiling/Terme";
import {
  ceilingTermIndefiniteText,
  ceilingTermWithArticleText,
  ceilingTermWithScopeText,
} from "@/lib/fee-regime-labels";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { cn } from "@/lib/utils";
import { PLAN_LIMITS } from "@/lib/plan-limits";
import { FREE_UNLOCK_LABEL, unlockedItemsText } from "@/lib/sale-unlocks";

/*
 * Les contenus de /offres qui ne dépendent ni du compte, ni de l'essai, ni de l'état de la
 * souscription : seulement des régimes de frais ouverts, connus du serveur. Ils sont calculés et
 * rendus par `page.tsx`, puis passés au composant client `OffersPage` : leurs textes ne partent
 * pas dans le JavaScript de la page. Ce qui dépend du navigateur reste dans `OffersPage`,
 * de même que la bulle `Terme` des avantages.
 */

const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

export type Benefit = {
  title: string;
  text: string;
  /** Terme du titre à définir : la bulle « ? » suit le titre. */
  term?: TermeKey;
};

export type OffersFixedContent = {
  /**
   * Régimes de frais ouverts pour lesquels ces contenus sont calculés ; absent : tous ceux dont les
   * règles sont définies. Les textes que `OffersPage` calcule (comparatif, description d'Analyse,
   * FAQ) les reprennent d'ici : la page ne peut pas mêler deux jeux de régimes.
   */
  openFeeRegimes?: readonly FeeRegimeKey[];
  benefits: readonly Benefit[];
  /** Ce que le déblocage d'une vente ouvre : repris par la carte Découverte et par le texte des tarifs. */
  unlockedItems: string;
  discoveryFeatures: readonly string[];
  analysisFeatures: readonly string[];
  /** Le schéma « valeur estimée − marge − frais − travaux = enchère plafond », sous l'en-tête. */
  decisionEquation: ReactNode;
  /** Sous le comparatif : d'où viennent les scénarios et les statistiques. */
  comparisonNote: ReactNode;
  /** En bas de page : les estimations ne sont pas un conseil. */
  disclaimer: ReactNode;
};

/** Le terme du plafond (« enchère plafond », « offre plafond ») suit les régimes ouverts. */
export function offersFixedContent(open?: readonly FeeRegimeKey[]): OffersFixedContent {
  const unlockedItems = unlockedItemsText({
    ceiling: ceilingTermWithArticleText(open),
    statistics: true,
  });
  return {
    openFeeRegimes: open,
    benefits: [
      {
        title: `${capitalized(ceilingTermIndefiniteText(open))} chiffrée`,
        term: "enchere-plafond",
        text: "Valeur estimée, frais, travaux et marge de sécurité : vous voyez d’où vient votre limite et vous l’ajustez selon votre projet.",
      },
      {
        title: "Des alertes sur les nouvelles ventes",
        text: "Fixez vos critères une fois : un email récapitulatif quotidien vous signale les ventes qui correspondent (hebdomadaire avec le compte gratuit).",
      },
      {
        title: "Des comparables de ventes réelles",
        text: "L’estimation du bien s’appuie sur des ventes comparables réellement conclues autour du bien, avec leur source.",
      },
    ],
    unlockedItems,
    discoveryFeatures: [
      `${FREE_UNLOCK_LABEL} : ${unlockedItems}`,
      "Fiches complètes : adresse, photos, description, occupation, visites et contact",
      // La fourchette et l'écart chiffré ne sont plus gratuits (décision du 15/11/2026).
      "Niveau d’écart avec le marché et aperçu chiffré de l’analyse (nombre de ventes comparables, de points relevés dans les pièces, de passages)",
      `Une alerte avec un email récapitulatif par semaine, ${PLAN_LIMITS.decouverte.favoriteSales} favoris`,
      "Simulateur de financement, risques de la commune et annuaire des avocats",
    ],
    analysisFeatures: [
      `${capitalized(ceilingTermWithScopeText(open))} chiffrée : travaux, libération, portage et tous les frais`,
      "Pièces du dossier et leur lecture, pour les ventes qui en comportent : points clés cités avec la page",
      "Historique de la vente, quand il existe : passages précédents, baisses de mise à prix, reports",
      "Estimation détaillée et ventes comparables",
      `Jusqu’à ${PLAN_LIMITS.analyse.watchedZones} alertes avec email quotidien, favoris illimités`,
      "Suivi des changements de vos favoris (date, mise à prix, statut, documents), consultable dans Mes ventes",
      "Statistiques des tribunaux : prix d’adjudication, quand l’historique du tribunal est suffisant ; rapport PDF et export des résultats",
    ],
    decisionEquation: <DecisionEquation />,
    comparisonNote: <ComparisonNote />,
    disclaimer: <Disclaimer />,
  };
}

/**
 * L'équation du plafond en points à compter : des colonnes de cinq, donc une largeur par ligne. Les
 * proportions sont celles d'un exemple, le schéma le dit (« Schéma indicatif »).
 */
const EQUATION_ROWS = 5;
const EQUATION = [
  { label: "Enchère plafond (simulation)", columns: 27, color: "text-(--gilt)" },
  { label: "Travaux inclus par défaut", columns: 7, color: "text-surface" },
  { label: "Frais", columns: 5, color: "text-(--gold)" },
  { label: "Marge de sécurité", columns: 5, color: "text-surface/45" },
];

function DecisionEquation() {
  return (
    <section
      aria-labelledby="formule"
      className="on-dark bg-brand-navy-soft px-(--page-gutter) py-14 lg:py-20"
    >
      <h2 id="formule" className="title-section max-w-[25em] text-[clamp(32px,3.3vw,52px)]">
        Enchère plafond = valeur estimée moins marge de sécurité moins frais et travaux.
      </h2>
      <div aria-hidden className="mt-10 lg:mt-12">
        <p className="title-row border-x border-t border-current/60 px-3 pt-3.5 pb-4 text-center">
          Valeur estimée
        </p>
        <PointStrip
          grid={{ rows: EQUATION_ROWS, size: 14, gap: 6 }}
          segments={EQUATION.map(({ columns, color }) => ({
            points: columns * EQUATION_ROWS,
            className: color,
          }))}
          className="h-auto w-full"
        />
        <div className="mt-5 grid gap-y-3.5 lg:mt-4 lg:grid-cols-[27fr_7fr_5fr_5fr]">
          {EQUATION.map(({ label, color }, index) => (
            <p
              key={label}
              className={cn(
                "title-row flex items-baseline gap-3 break-words hyphens-auto",
                index === 0
                  ? "text-[clamp(30px,3.3vw,52px)] text-(--gilt)"
                  : "lg:border-l lg:border-rule lg:pt-1 lg:pr-3 lg:pb-3 lg:pl-3.5",
              )}
            >
              <span className={cn("size-2.5 shrink-0 self-center bg-current lg:hidden", color)} />
              {label}
            </p>
          ))}
        </div>
      </div>
      <p className="mt-7 max-w-[68ch] text-note leading-relaxed text-ink-soft">
        Schéma indicatif : ajustez les frais et les travaux selon les pièces disponibles et la
        visite du bien.
      </p>
    </section>
  );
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
