import budgetArticle from "@/content/resources/prix-plafond-encheres-immobilieres.json";
import selectionArticle from "@/content/resources/analyser-opportunite-encheres.json";
import occupationArticle from "@/content/resources/acheter-bien-occupe-encheres.json";
import buildingArticle from "@/content/resources/immeuble-rapport-encheres.json";
import hearingArticle from "@/content/resources/jour-audience-encheres-role-avocat.json";
import afterAwardArticle from "@/content/resources/apres-adjudication-surenchere-paiement-titre-vente.json";
import saleTypesArticle from "@/content/resources/ventes-notariales-domaniales-differences-tribunal.json";
import saleConditionsArticle from "@/content/resources/lire-cahier-conditions-vente-preparer-visite.json";
import costsArticle from "@/content/resources/frais-vente-encheres-judiciaire.json";
import financingArticle from "@/content/resources/financer-achat-encheres-pret-delais.json";
import licitationArticle from "@/content/resources/licitation-vente-bien-indivis-encheres-acheteur.json";
import seizureArticle from "@/content/resources/saisie-immobiliere-etapes-vente-forcee-acheteur.json";
import lawyerArticle from "@/content/resources/avocat-obligatoire-encherir-tribunal-choisir-mandat-cout.json";
import preemptionArticle from "@/content/resources/droit-de-preemption-encheres-commune-acheteur.json";
import guaranteeArticle from "@/content/resources/garantie-10-pourcent-cheque-banque-caution-encheres.json";
import condominiumArticle from "@/content/resources/copropriete-encheres-charges-assemblees.json";
import postponedSaleArticle from "@/content/resources/vente-encheres-immobiliere-reportee-retiree-annulee.json";
import liquidationArticle from "@/content/resources/liquidation-judiciaire-vente-immeuble-entreprise-encheres.json";
import marketGapArticle from "@/content/resources/mise-a-prix-valeur-de-marche-dvf-lire-ecart-encheres.json";
import planningArticle from "@/content/resources/lire-plu-bien-vendu-encheres.json";
import risksArticle from "@/content/resources/risques-georisques-avant-encherir.json";
import cadastreArticle from "@/content/resources/adresse-parcelle-cadastre-encheres.json";
import taxationArticle from "@/content/resources/fiscalite-achat-encheres-occuper-louer-revendre.json";
import glossaryArticle from "@/content/resources/glossaire-encheres-immobilieres.json";
import energyArticle from "@/content/resources/dpe-diagnostics-travaux-bien-energivore-plafond.json";
import houseArticle from "@/content/resources/acheter-maison-aux-encheres-etapes-frais-risques.json";
import adjudicationArticle from "@/content/resources/adjudication-immobiliere-vente-par-adjudication.json";
import notaryListingsArticle from "@/content/resources/immobilier-notaires-annonces-vente-interactive-encheres.json";
import stateSalesArticle from "@/content/resources/ventes-domaniales-etat-biens-immobiliers-mobiliers.json";
import onlineArticle from "@/content/resources/encheres-immobilieres-en-ligne-distance.json";
import findingSalesArticle from "@/content/resources/ou-trouver-ventes-encheres-judiciaires-immobilieres.json";
import saleConditionsGuideArticle from "@/content/resources/cahier-des-conditions-de-vente.json";
import findingConditionsArticle from "@/content/resources/ou-trouver-cahier-des-conditions-de-vente.json";
import { GUIDE_READING_MINUTES } from "@/lib/guide-dates";

/** Un terme défini dans un glossaire : une phrase, un renvoi vers l'article détaillé et la source. */
interface ResourceGlossaryEntry {
  term: string;
  definition: string;
  /** Page du site qui détaille le terme (article, guide, simulateur). */
  href?: string;
  /** Texte officiel qui fonde la définition (article de loi, service-public.fr…). */
  source?: string;
}

/** Une question de la FAQ visible d'un article, reprise à l'identique dans le balisage FAQPage. */
interface ResourceFaqItem {
  question: string;
  answer: string;
}

/** Lien vers une autre page du site (article, simulateur, guide…). */
export interface ResourceLink {
  label: string;
  href: string;
}

/** Un tableau d'article. */
export interface ResourceTable {
  headers: string[];
  rows: string[][];
  /**
   * Dessine en points les nombres de la dernière colonne, au pas de `value` (« 1 000 € » le point) :
   * une bande par ligne, ou une seule avec `sum` (un prix, ce qui s'y ajoute, puis deux totaux).
   */
  points?: { value: number; unit: string; sum?: boolean };
}

interface ResourceSection {
  id: string;
  title: string;
  paragraphs: string[];
  bullets?: string[];
  table?: ResourceTable;
  callout?: { title: string; text: string };
  /** Liens vers d'autres pages du site (simulateur, guide…), affichés sous le texte de la section. */
  links?: ResourceLink[];
  /** Définitions d'un glossaire (une entrée par terme). */
  glossary?: ResourceGlossaryEntry[];
}

interface ResourceContent {
  slug: string;
  publishedAt: string;
  /** Last substantial change (`AAAA-MM-JJ`): `dateModified` of the article and sitemap `lastmod`. */
  updatedAt?: string;
  title: string;
  /**
   * `<title>` and share title when the headline is too long for a search result (60 characters
   * with the " - Immojudis" suffix). The `h1` and the cards keep `title`.
   */
  seoTitle?: string;
  category: string;
  description: string;
  /**
   * Meta description and share description when `description` is too long for a search result
   * (158 characters at most). The page keeps `description` under its headline.
   */
  seoDescription?: string;
  intro: string[];
  /** Liens vers les articles cités dans `intro`, affichés sous l'introduction. */
  introLinks?: ResourceLink[];
  /**
   * Réponse directe à la question de l'article, en 2 ou 3 phrases, affichée en tête (articles clés).
   */
  directAnswer?: string;
  takeaways: string[];
  sections: ResourceSection[];
  /** FAQ visible de 3 à 5 questions ; le balisage FAQPage de la page reprend ce texte à l'identique. */
  faq?: ResourceFaqItem[];
  sources: { label: string; url: string }[];
}

export interface ResourceSummary {
  slug: string;
  title: string;
  category: string;
  description: string;
  href: string;
  image: string;
  readingMinutes: number;
  publishedAt?: string;
}

export type ResourceArticle = ResourceContent & ResourceSummary;

function defineArticle(content: ResourceContent, image: string): ResourceArticle {
  const text = [
    content.title,
    content.directAnswer ?? "",
    ...content.intro,
    ...content.takeaways,
    ...content.sections.flatMap((section) => [
      section.title,
      ...section.paragraphs,
      ...(section.bullets ?? []),
      ...(section.table?.headers ?? []),
      ...(section.table?.rows.flat() ?? []),
      section.callout?.title ?? "",
      section.callout?.text ?? "",
      ...(section.glossary ?? []).flatMap((entry) => [entry.term, entry.definition]),
    ]),
    ...(content.faq ?? []).flatMap((item) => [item.question, item.answer]),
  ].join(" ");

  return {
    ...content,
    href: `/ressources/${content.slug}`,
    image,
    readingMinutes: Math.max(1, Math.ceil(text.trim().split(/\s+/).length / 200)),
  };
}

export const RESOURCE_ARTICLES: ResourceArticle[] = [
  defineArticle(hearingArticle, "/media/landing/auction-toulouse.webp"),
  defineArticle(afterAwardArticle, "/media/landing/gallery-townhouse.webp"),
  defineArticle(saleTypesArticle, "/media/landing/judicial-candle.webp"),
  defineArticle(saleConditionsArticle, "/media/landing/home-bordeaux-twilight.webp"),
  defineArticle(costsArticle, "/media/landing/justice-goddess.webp"),
  defineArticle(financingArticle, "/media/landing/gallery-land.webp"),
  defineArticle(budgetArticle, "/media/landing/auction-bordeaux.webp"),
  defineArticle(occupationArticle, "/media/landing/dossier-apartment.webp"),
  defineArticle(buildingArticle, "/media/landing/auction-lyon.webp"),
  defineArticle(selectionArticle, "/media/landing/auction-nantes.webp"),
  defineArticle(seizureArticle, "/media/landing/justice-goddess.webp"),
  defineArticle(licitationArticle, "/media/landing/home-favorites.webp"),
  defineArticle(lawyerArticle, "/media/landing/auction-toulouse.webp"),
  defineArticle(preemptionArticle, "/media/landing/auction-nantes.webp"),
  defineArticle(guaranteeArticle, "/media/landing/dossier-apartment.webp"),
  defineArticle(condominiumArticle, "/media/landing/auction-lyon.webp"),
  defineArticle(postponedSaleArticle, "/media/landing/auction-bordeaux.webp"),
  defineArticle(liquidationArticle, "/media/landing/gallery-townhouse.webp"),
  defineArticle(marketGapArticle, "/media/landing/home-favorites.webp"),
  defineArticle(planningArticle, "/media/landing/gallery-land.webp"),
  defineArticle(risksArticle, "/media/landing/auction-lyon.webp"),
  defineArticle(cadastreArticle, "/media/landing/dossier-apartment.webp"),
  defineArticle(taxationArticle, "/media/landing/home-favorites.webp"),
  defineArticle(glossaryArticle, "/media/landing/judicial-candle.webp"),
  defineArticle(energyArticle, "/media/landing/home-bordeaux-twilight.webp"),
  defineArticle(houseArticle, "/media/landing/gallery-townhouse.webp"),
  defineArticle(adjudicationArticle, "/media/landing/auction-toulouse.webp"),
  defineArticle(notaryListingsArticle, "/media/landing/dossier-apartment.webp"),
  defineArticle(stateSalesArticle, "/media/landing/gallery-land.webp"),
  defineArticle(onlineArticle, "/media/landing/home-favorites.webp"),
  defineArticle(findingSalesArticle, "/media/landing/auction-nantes.webp"),
  defineArticle(saleConditionsGuideArticle, "/media/landing/dossier-apartment.webp"),
  defineArticle(findingConditionsArticle, "/media/landing/judicial-candle.webp"),
];

export const EXISTING_GUIDE: ResourceSummary = {
  slug: "ventes-immobilieres-judiciaires",
  title:
    "Ventes aux enchères judiciaires immobilières : trouvez, analysez et décidez avant d’enchérir",
  category: "Les fondamentaux",
  description:
    "De la première annonce à l’audience : les procédures, les documents à lire, les frais et les risques à comprendre pour préparer votre achat.",
  href: "/ventes-immobilieres-judiciaires",
  image: "/media/landing/judicial-candle.webp",
  // Même valeur que la mention de la page du guide (source unique : `src/lib/guide-dates.ts`).
  readingMinutes: GUIDE_READING_MINUTES,
};

export const RESOURCE_SUMMARIES: ResourceSummary[] = [
  EXISTING_GUIDE,
  ...RESOURCE_ARTICLES.map(
    ({ slug, title, category, description, href, image, readingMinutes, publishedAt }) => ({
      slug,
      title,
      category,
      description,
      href,
      image,
      readingMinutes,
      publishedAt,
    }),
  ),
];

/** Title used for `<title>` and the share cards: `seoTitle` when set, the headline otherwise. */
export function resourceDocumentTitle(
  article: Pick<ResourceArticle, "title" | "seoTitle">,
): string {
  return article.seoTitle?.trim() || article.title;
}

/** Longest `seoDescription`: what a search result shows of a meta description. */
export const RESOURCE_SEO_DESCRIPTION_MAX_LENGTH = 158;

/** Meta description and share description: `seoDescription` when set, `description` otherwise. */
export function resourceDocumentDescription(
  article: Pick<ResourceArticle, "description" | "seoDescription">,
): string {
  return article.seoDescription?.trim() || article.description;
}

/** Last modification date of an article: `updatedAt`, or the publication date. */
export function resourceLastModified(
  article: Pick<ResourceArticle, "publishedAt" | "updatedAt">,
): string {
  return article.updatedAt || article.publishedAt;
}

/** The date of the article changed last (ISO dates compare as text). */
export function newestResourceDate(): string {
  return RESOURCE_ARTICLES.map(resourceLastModified).reduce((a, b) => (a > b ? a : b));
}

export function getResourceArticle(slug: string): ResourceArticle | undefined {
  return RESOURCE_ARTICLES.find((article) => article.slug === slug);
}
