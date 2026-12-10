import { PREPARATION_HREF, type SiteLink } from "@/lib/navigation";
import { getResourceArticle, type ResourceArticle } from "@/lib/resource-articles";

/**
 * Page « Préparer une enchère » (`/preparer-une-enchere`) : les étapes d'une préparation et, pour
 * chacune, les articles de `/ressources` et les pages du site qui la détaillent. Ce module est la
 * seule source du rangement des articles par étape ; la page ne fait que l'afficher.
 *
 * Les textes des étapes décrivent sans prescrire et n'affirment aucun fait juridique qui ne soit
 * déjà dans un guide du site : un délai, un montant ou un pourcentage se lit dans le guide lié.
 */
export const PREPARATION_PATH = PREPARATION_HREF;

export type PreparationStepId =
  | "reperer"
  | "lire"
  | "visiter"
  | "chiffrer"
  | "avocat"
  | "audience"
  | "apres";

export interface PreparationStep {
  id: PreparationStepId;
  title: string;
  paragraphs: readonly string[];
  /** Pages du site hors articles (outils, annuaire, catalogue), dans l'ordre d'affichage. */
  tools: readonly SiteLink[];
}

export const PREPARATION_STEPS: readonly PreparationStep[] = [
  {
    id: "reperer",
    title: "Repérer une vente",
    paragraphs: [
      "Une vente immobilière aux enchères est organisée par un tribunal, par un notaire ou par l’État. Le type de vente change la procédure, les documents à lire et la façon d’enchérir.",
      "Le catalogue d’Immojudis rassemble des ventes à venir publiées en ligne, filtrables par lieu, type de bien, mise à prix et date. Il n’est pas exhaustif.",
    ],
    tools: [{ href: "/sales", label: "Rechercher une vente" }],
  },
  {
    id: "lire",
    title: "Lire l’annonce et le cahier des conditions de vente",
    paragraphs: [
      "L’annonce résume la vente. Au tribunal, le cahier des conditions de vente fixe les règles de la vente et décrit le bien, son occupation et les diagnostics ; chez le notaire ou pour l’État, ce document est souvent appelé cahier des charges.",
      "Les guides de cette étape indiquent où trouver le cahier, quelles clauses lire en premier et comment situer le bien : cadastre, urbanisme, risques, copropriété, occupation.",
    ],
    tools: [{ href: "/annonce-exemple", label: "Voir une fiche exemple" }],
  },
  {
    id: "visiter",
    title: "Visiter le bien",
    paragraphs: [
      "Les visites, quand elles sont prévues, ont lieu aux dates indiquées dans l’annonce.",
      "Le guide de cette étape décrit comment préparer la visite et transformer ce que l’on voit en hypothèses chiffrées.",
    ],
    tools: [],
  },
  {
    id: "chiffrer",
    title: "Chiffrer : frais, travaux, enchère plafond",
    paragraphs: [
      "Des frais s’ajoutent au prix d’adjudication ; leur détail est dans le guide des frais. Les travaux, le financement et la fiscalité pèsent aussi sur le coût complet.",
      "L’enchère plafond est la limite fixée avant l’audience à partir de ce coût complet. Le simulateur de frais en donne un ordre de grandeur, et la fiche exemple montre le calcul d’une enchère plafond.",
    ],
    tools: [
      { href: "/simulateur-frais-encheres", label: "Simulateur de frais" },
      { href: "/annonce-exemple", label: "L’enchère plafond sur la fiche exemple" },
    ],
  },
  {
    id: "avocat",
    title: "Choisir un avocat et préparer la garantie",
    paragraphs: [
      "Au tribunal, les enchères sont portées par un avocat inscrit au barreau du tribunal compétent. Avant l’audience, il se fait remettre une garantie, par chèque de banque ou caution bancaire ; son montant et ses règles sont dans le guide de la garantie.",
      "Chez le notaire et pour l’État, les conditions de participation sont celles du cahier des charges.",
    ],
    tools: [{ href: "/avocats", label: "Annuaire des avocats" }],
  },
  {
    id: "audience",
    title: "Le jour de l’audience",
    paragraphs: [
      "Au tribunal, l’adjudication attribue le bien au dernier et plus offrant enchérisseur à l’issue de l’audience ; une vente notariale en ligne suit ses propres règles. Une vente peut aussi être reportée, retirée ou annulée.",
      "Les guides de cette étape décrivent le déroulé des enchères, le rôle de l’avocat et ce qui se fait ou non à distance.",
    ],
    tools: [{ href: "/audiences-a-venir", label: "Audiences à venir" }],
  },
  {
    id: "apres",
    title: "Après l’adjudication : surenchère, paiement",
    paragraphs: [
      "Au tribunal, l’achat ne devient définitif qu’à l’issue du délai de surenchère ; viennent ensuite le paiement du prix et des frais, puis le titre de vente.",
      "Les guides de cette étape détaillent cette chronologie, les délais et le droit de préemption de la commune.",
    ],
    tools: [{ href: "/simulateur-frais-encheres", label: "Calculer une surenchère" }],
  },
];

/**
 * Étape de chaque article de `/ressources`, dans l'ordre d'affichage sous l'étape. `null` : article
 * rattaché à aucune étape, pour la raison dite en commentaire. Chaque article du registre a une
 * entrée, et seulement eux (un test le vérifie) : un nouvel article ne peut pas être oublié.
 */
export const RESOURCE_PREPARATION_STEP: Readonly<Record<string, PreparationStepId | null>> = {
  "ou-trouver-ventes-encheres-judiciaires-immobilieres": "reperer",
  "ventes-notariales-domaniales-differences-tribunal": "reperer",
  "saisie-immobiliere-etapes-vente-forcee-acheteur": "reperer",
  "licitation-vente-bien-indivis-encheres-acheteur": "reperer",
  "liquidation-judiciaire-vente-immeuble-entreprise-encheres": "reperer",
  "immobilier-notaires-annonces-vente-interactive-encheres": "reperer",
  "ventes-domaniales-etat-biens-immobiliers-mobiliers": "reperer",

  "ou-trouver-cahier-des-conditions-de-vente": "lire",
  "cahier-des-conditions-de-vente": "lire",
  "clauses-cahier-conditions-vente-a-lire-en-premier": "lire",
  "acheter-bien-occupe-encheres": "lire",
  "copropriete-encheres-charges-assemblees": "lire",
  "adresse-parcelle-cadastre-encheres": "lire",
  "lire-plu-bien-vendu-encheres": "lire",
  "risques-georisques-avant-encherir": "lire",

  "lire-cahier-conditions-vente-preparer-visite": "visiter",

  "frais-vente-encheres-judiciaire": "chiffrer",
  "prix-plafond-encheres-immobilieres": "chiffrer",
  "mise-a-prix-valeur-de-marche-dvf-lire-ecart-encheres": "chiffrer",
  "dpe-diagnostics-travaux-bien-energivore-plafond": "chiffrer",
  "financer-achat-encheres-pret-delais": "chiffrer",
  "fiscalite-achat-encheres-occuper-louer-revendre": "chiffrer",
  "analyser-opportunite-encheres": "chiffrer",
  "immeuble-rapport-encheres": "chiffrer",

  "avocat-obligatoire-encherir-tribunal-choisir-mandat-cout": "avocat",
  "garantie-10-pourcent-cheque-banque-caution-encheres": "avocat",

  "jour-audience-encheres-role-avocat": "audience",
  "adjudication-immobiliere-vente-par-adjudication": "audience",
  "vente-encheres-immobiliere-reportee-retiree-annulee": "audience",
  "encheres-immobilieres-en-ligne-distance": "audience",

  "apres-adjudication-surenchere-paiement-titre-vente": "apres",
  "droit-de-preemption-encheres-commune-acheteur": "apres",

  // Lexique de référence du site : lié en tête de page (`PREPARATION_GLOSSARY`), pas à une étape.
  "glossaire-encheres-immobilieres": null,
  // Vue d'ensemble de toutes les étapes pour une maison : elle ne relève d'aucune étape en propre.
  "acheter-maison-aux-encheres-etapes-frais-risques": null,
};

function registeredArticle(slug: string): ResourceArticle {
  const article = getResourceArticle(slug);
  if (!article) throw new Error(`auction-preparation : article « ${slug} » absent de /ressources`);
  return article;
}

/** L'article qui définit les termes des enchères, cité en tête de page comme lexique de référence. */
export const PREPARATION_GLOSSARY = registeredArticle("glossaire-encheres-immobilieres");

/** Les articles d'une étape, dans l'ordre de `RESOURCE_PREPARATION_STEP`. */
export function preparationStepArticles(stepId: PreparationStepId): ResourceArticle[] {
  return Object.entries(RESOURCE_PREPARATION_STEP)
    .filter(([, step]) => step === stepId)
    .map(([slug]) => registeredArticle(slug));
}
