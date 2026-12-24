import "server-only";
import type { ReactNode } from "react";
import BadgeEuro from "lucide-react/dist/esm/icons/badge-euro.js";
import Bell from "lucide-react/dist/esm/icons/bell.js";
import Building2 from "lucide-react/dist/esm/icons/building-2.js";
import FileText from "lucide-react/dist/esm/icons/file-text.js";
import Scale from "lucide-react/dist/esm/icons/scale.js";
import ShieldCheck from "lucide-react/dist/esm/icons/shield-check.js";
import Wrench from "lucide-react/dist/esm/icons/wrench.js";
import type { TermeKey } from "@/components/ceiling/Terme";
import {
  ceilingTermIndefiniteText,
  ceilingTermWithArticleText,
  ceilingTermWithScopeText,
} from "@/lib/fee-regime-labels";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { PLAN_LIMITS } from "@/lib/plan-limits";
import { FREE_UNLOCK_LABEL, unlockedItemsText } from "@/lib/sale-unlocks";

/*
 * Les contenus de /offres qui ne dépendent ni du compte, ni de l'essai, ni de l'état de la
 * souscription : seulement des régimes de frais ouverts, connus du serveur. Ils sont calculés et
 * rendus par `page.tsx`, puis passés au composant client `OffersPage` : leurs textes et leurs icônes
 * ne partent pas dans le JavaScript de la page. Ce qui dépend du navigateur reste dans `OffersPage`,
 * de même que la bulle `Terme` des avantages.
 */

const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

export type Benefit = {
  icon: ReactNode;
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
  /** Le schéma « valeur estimée − marge − frais − travaux = enchère plafond », en tête de page. */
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
        icon: <BadgeEuro className="size-6" aria-hidden />,
        title: `${capitalized(ceilingTermIndefiniteText(open))} chiffrée`,
        term: "enchere-plafond",
        text: "Valeur estimée, frais, travaux et marge de sécurité : vous voyez d’où vient votre limite et vous l’ajustez selon votre projet.",
      },
      {
        icon: <Bell className="size-6" aria-hidden />,
        title: "Des alertes sur les nouvelles ventes",
        text: "Fixez vos critères une fois : un email récapitulatif quotidien vous signale les ventes qui correspondent (hebdomadaire avec le compte gratuit).",
      },
      {
        icon: <Building2 className="size-6" aria-hidden />,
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

function DecisionEquation() {
  const items = [
    { icon: <Building2 className="size-7" />, label: "Valeur estimée", sign: "−" },
    { icon: <ShieldCheck className="size-7" />, label: "Marge de sécurité", sign: "−" },
    { icon: <FileText className="size-7" />, label: "Frais", sign: "−" },
    {
      icon: <Wrench className="size-7" />,
      label: "Travaux inclus par défaut",
      sign: "=",
      accent: true,
    },
    { icon: <BadgeEuro className="size-8" />, label: "Enchère plafond (simulation)", result: true },
  ];

  return (
    <div>
      <p className="sr-only">
        Enchère plafond = valeur estimée moins marge de sécurité moins frais et travaux.
      </p>
      <div className="grid grid-cols-5 items-start gap-2" aria-hidden>
        {items.map((item) => (
          <div key={item.label} className="relative text-center">
            <span
              className={`mx-auto grid size-12 place-items-center rounded-full border min-[400px]:size-14 sm:size-16 ${
                item.result
                  ? "border-brand-navy bg-brand-navy text-white"
                  : "border-white bg-white text-brand-navy shadow-sm"
              }`}
            >
              {item.icon}
            </span>
            <p
              className={`mt-3 hyphens-auto break-words text-xs font-semibold leading-tight sm:text-sm ${
                item.accent ? "text-gold-text" : "text-brand-navy"
              }`}
            >
              {item.label}
            </p>
            {item.sign ? (
              <span className="absolute -right-2 top-4 text-2xl font-semibold text-gold-text">
                {item.sign}
              </span>
            ) : null}
          </div>
        ))}
      </div>
      <div className="mt-7 border-t border-gold pt-6 text-center">
        <p className="text-sm font-medium leading-relaxed sm:text-base">
          Schéma indicatif : ajustez les frais et les travaux selon les pièces disponibles et la
          visite du bien.
        </p>
      </div>
    </div>
  );
}

function ComparisonNote() {
  return (
    <p className="mt-4 text-sm text-ink-soft">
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
    <p className="mt-8 flex items-start gap-3 text-sm text-ink-soft">
      <Scale className="mt-0.5 size-4 shrink-0 text-gold-text" aria-hidden />
      Les estimations et simulations sont des aides à la décision : elles ne constituent ni une
      expertise, ni un conseil juridique ou financier.
    </p>
  );
}
