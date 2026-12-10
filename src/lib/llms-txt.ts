import { PREPARATION_PATH } from "@/lib/auction-preparation";
import { COMPANY_DESCRIPTION } from "@/lib/company-description";
import { DEPARTMENT_PAGES_PATH } from "@/lib/department-pages";
import { MARKET_GAP_METHOD_PATH } from "@/lib/market-gap";
import { OBSERVATORY_PATH, OBSERVATORY_TITLE } from "@/lib/observatory";
import { EXISTING_GUIDE, RESOURCE_ARTICLES } from "@/lib/resource-articles";
import { SALE_LANDING_PAGES } from "@/lib/sale-landing-pages";
import { SALES_PATH } from "@/lib/sales-isr";
import { TRIBUNAL_PAGES_PATH } from "@/lib/tribunal-pages";
import { HEARINGS_PATH } from "@/lib/upcoming-hearings";

/**
 * Contenu de `/llms.txt` : un résumé d'Immojudis, ses pages éditoriales et les pages d'entrée du
 * catalogue (liste des ventes, départements, tribunaux, audiences, ventes par type).
 *
 * Décision du propriétaire du 02/12/2026 : les pages d'entrée du catalogue y figurent. Sur 14 jours,
 * les assistants IA qui lisent le site pour un internaute demandaient presque uniquement des fiches
 * de vente et des pages département, que ce fichier taisait. Aucune fiche de vente n'y est listée
 * une à une, ni aucune page d'un seul département ou d'un seul tribunal : le fichier indique où
 * chercher, il n'est pas une copie du catalogue (les annonces viennent de tiers).
 *
 * Règle de regroupement (le fichier grossit avec chaque article ; 22 articles font environ 70 % du
 * texte, et la limite de 11 000 caractères est un choix interne, pas celle d'un lecteur ; elle était
 * de 10 000 avant la section du catalogue, qui en a pris environ 1 400) :
 *  1. Les pages principales, les méthodes et les outils gardent leur description, plafonnée à
 *     `LLMS_TXT_DESCRIPTION_MAX` caractères (un test le vérifie).
 *  2. Les articles sont groupés sous `## Articles`. Au-delà de `LLMS_TXT_REGROUP_ABOVE_CHARS`
 *     caractères au total, ou de `LLMS_TXT_REGROUP_ABOVE_ARTICLES` articles, seuls les articles
 *     pivots (`LLMS_TXT_PIVOT_ARTICLES`) gardent leur description ; les autres passent en titre seul
 *     sous `## Optional`, la section que llmstxt.org réserve aux liens qu'un lecteur peut ignorer.
 *  3. Les tests mesurent le fichier en caractères (moins de 11 000) et en octets (moins de
 *     13 000 : chaque accent pèse 2 octets, chaque apostrophe typographique 3).
 * Un nouvel article n'a donc pas à faire relever la limite : il rejoint `## Optional`.
 */
export type LlmsTxtPage = { title: string; path: string; description: string };

// La description est celle du site entier (`company-description.ts`) ; la suite précise la portée.
const LLMS_TXT_SUMMARY = `${COMPANY_DESCRIPTION} Les ventes sont celles du tribunal, d’un notaire ou domaniales ; les annonces sont publiées par des tiers. Les informations sont indicatives ; elles ne constituent ni un conseil juridique ni un conseil financier, et seuls les documents officiels de chaque vente font foi.`;

// Ce qu'un assistant doit savoir avant de citer une vente : où la trouver, ce que la fiche publique
// dit, ce qu'elle ne dit pas, et que l'annonce peut changer. Chaque affirmation se lit sur la fiche
// publique elle-même (`SalePublicPreview`) ; aucun prix d'offre ni promesse (un test le vérifie).
const LLMS_TXT_SCOPE_NOTE =
  "Ce fichier liste les pages éditoriales et les pages d’entrée du catalogue ; les fiches de vente s’atteignent depuis la section « Ventes à venir ». Une fiche publique indique le type de bien, la commune, la surface, la mise à prix, la date et le lieu de la vente ; l’adresse précise et l’analyse demandent un compte. Une vente peut être reportée ou retirée : citer l’adresse de la fiche et la date de consultation, et renvoyer aux pièces officielles. Les annonces et leurs photos viennent de tiers, qui conservent leurs droits.";

/** Pages éditoriales hors articles, dans l'ordre du fichier. Chaque chemin est une page existante. */
const LLMS_TXT_MAIN_PAGES: readonly LlmsTxtPage[] = [
  {
    title: "Accueil",
    path: "/",
    description: "Présentation d’Immojudis et accès aux ventes immobilières aux enchères.",
  },
  {
    title: EXISTING_GUIDE.title,
    path: EXISTING_GUIDE.href,
    description: EXISTING_GUIDE.description,
  },
  {
    title: "Comment ça marche",
    path: "/comment-ca-marche",
    description:
      "Les étapes pour préparer une vente aux enchères : repérer une vente, comprendre le bien, fixer son enchère plafond, se faire accompagner.",
  },
  {
    title: "Préparer une enchère",
    path: PREPARATION_PATH,
    description:
      "Les étapes d’un achat aux enchères, de la recherche d’une vente à l’après-adjudication, et les guides et outils qui détaillent chacune.",
  },
  {
    title: "À propos",
    path: "/a-propos",
    description:
      "Ce qu’est Immojudis, d’où viennent les données, l’indépendance vis-à-vis des tribunaux et ce que le site ne fait pas.",
  },
  {
    title: "Ressources",
    path: "/ressources",
    description: "Les articles d’Immojudis sur les ventes aux enchères immobilières.",
  },
];

/**
 * Pages d'entrée du catalogue : la liste des ventes et ses regroupements. Jamais une fiche de vente,
 * ni la page d'un seul département ou d'un seul tribunal (un test le vérifie).
 *
 * Elles sont listées sans condition, alors que le sitemap en retire certaines sous un seuil
 * (`src/app/sitemap.ts` : départements, tribunaux, audiences, pages par type). Le choix est voulu :
 * connaître ces seuils exige une lecture en base, et cette route doit rester légère, sans dépendre
 * de la base. Conséquence connue : pendant un catalogue presque vide, ce fichier peut mentionner une
 * page qui répond 200 mais porte alors `noindex` ; elle reste une page valide, avec ses explications.
 */
const LLMS_TXT_CATALOGUE_PAGES: readonly LlmsTxtPage[] = [
  {
    title: "Toutes les ventes à venir",
    path: SALES_PATH,
    description:
      "Ventes au tribunal, chez le notaire et domaniales, filtrables par lieu, type de bien, mise à prix et date.",
  },
  {
    title: "Ventes par département",
    path: DEPARTMENT_PAGES_PATH,
    description:
      "Par département : ventes à venir, prochaine audience, mise à prix médiane au tribunal.",
  },
  {
    title: "Tribunaux",
    path: TRIBUNAL_PAGES_PATH,
    description:
      "Ventes judiciaires à venir, prochaine audience et mise à prix médiane par tribunal.",
  },
  {
    title: "Audiences à venir",
    path: HEARINGS_PATH,
    description: "Calendrier des prochaines audiences de vente.",
  },
  {
    title: SALE_LANDING_PAGES.house.label,
    path: SALE_LANDING_PAGES.house.path,
    description: "Maisons en vente aux enchères, à venir.",
  },
  {
    title: SALE_LANDING_PAGES.apartment.label,
    path: SALE_LANDING_PAGES.apartment.path,
    description: "Appartements en vente aux enchères, à venir.",
  },
  {
    title: SALE_LANDING_PAGES.notary.label,
    path: SALE_LANDING_PAGES.notary.path,
    description: "Ventes aux enchères des notaires, à venir.",
  },
  {
    title: SALE_LANDING_PAGES.state.label,
    path: SALE_LANDING_PAGES.state.path,
    description: "Biens immobiliers vendus par l’État (ventes domaniales).",
  },
];

const LLMS_TXT_METHOD_PAGES: readonly LlmsTxtPage[] = [
  {
    title: OBSERVATORY_TITLE,
    path: OBSERVATORY_PATH,
    description:
      "Étude chiffrée d’après les fichiers fonciers publics (DVF) : adjudications immobilières de 2014 à 2024, prix, écart au marché, méthode et données.",
  },
  {
    title: "Comment est calculé l’écart avec le marché",
    path: MARKET_GAP_METHOD_PATH,
    description:
      "Source DVF, ventes comparables, périmètre, période, repli et limites de l’écart entre la mise à prix et la valeur de marché estimée.",
  },
  {
    title: "Comment repérons-nous les pépites ?",
    path: "/methode-pepites",
    description:
      "Le repère « Pépite » : calcul automatique sur critères publics, seuils, prix probable, limites et indépendance.",
  },
  {
    title: "Classement des annonces",
    path: "/classement-des-annonces",
    description:
      "Comment les annonces sont classées, ce que signifie le repère « Annonce bien renseignée », la publicité des avocats et le retrait des ventes.",
  },
];

const LLMS_TXT_TOOL_PAGES: readonly LlmsTxtPage[] = [
  {
    title: "Simulateur de frais d’enchères",
    path: "/simulateur-frais-encheres",
    description:
      "Coût total d’un bien adjugé (émoluments, droits de mutation, frais), budget maximal d’enchère et surenchère du dixième.",
  },
  {
    title: "Offres",
    path: "/offres",
    description: "Les offres d’accès à Immojudis et ce que chacune comprend.",
  },
];

/** Longueur maximale de la description d'une page listée (pages principales, méthodes, outils). */
export const LLMS_TXT_DESCRIPTION_MAX = 160;
/** Au-delà de cette longueur du fichier complet, les articles non pivots passent en titre seul. */
export const LLMS_TXT_REGROUP_ABOVE_CHARS = 9_500;
/** Au-delà de ce nombre d'articles, de même. */
const LLMS_TXT_REGROUP_ABOVE_ARTICLES = 25;

/** Les articles pivots, qui gardent leur description : audience, après-adjudication, frais, enchère plafond, cahier des conditions de vente, financement, avocat, types de vente. */
export const LLMS_TXT_PIVOT_ARTICLES: readonly string[] = [
  "/ressources/jour-audience-encheres-role-avocat",
  "/ressources/apres-adjudication-surenchere-paiement-titre-vente",
  "/ressources/frais-vente-encheres-judiciaire",
  "/ressources/prix-plafond-encheres-immobilieres",
  "/ressources/lire-cahier-conditions-vente-preparer-visite",
  "/ressources/financer-achat-encheres-pret-delais",
  "/ressources/avocat-obligatoire-encherir-tribunal-choisir-mandat-cout",
  "/ressources/ventes-notariales-domaniales-differences-tribunal",
];

function llmsTxtArticles(): LlmsTxtPage[] {
  return RESOURCE_ARTICLES.map((article) => ({
    title: article.title,
    path: article.href,
    description: article.description,
  }));
}

/** Les pages listées, dans l'ordre du fichier (utile aux tests). */
export function llmsTxtPages(): LlmsTxtPage[] {
  return [
    ...LLMS_TXT_MAIN_PAGES,
    ...LLMS_TXT_CATALOGUE_PAGES,
    ...llmsTxtArticles(),
    ...LLMS_TXT_METHOD_PAGES,
    ...LLMS_TXT_TOOL_PAGES,
  ];
}

function line(origin: string, page: LlmsTxtPage): string {
  const url = page.path === "/" ? origin : `${origin}${page.path}`;
  return `- [${page.title}](${url}): ${page.description}`;
}

function section(origin: string, title: string, pages: readonly LlmsTxtPage[]): string {
  return [`## ${title}`, "", ...pages.map((page) => line(origin, page))].join("\n");
}

function assemble(origin: string, articleSections: string[]): string {
  return (
    [
      "# Immojudis",
      `> ${LLMS_TXT_SUMMARY}`,
      LLMS_TXT_SCOPE_NOTE,
      section(origin, "Pages principales", LLMS_TXT_MAIN_PAGES),
      section(origin, "Ventes à venir", LLMS_TXT_CATALOGUE_PAGES),
      articleSections[0],
      section(origin, "Méthodes et transparence", LLMS_TXT_METHOD_PAGES),
      section(origin, "Outils et offres", LLMS_TXT_TOOL_PAGES),
      ...articleSections.slice(1),
    ].join("\n\n") + "\n"
  );
}

/**
 * Texte de `/llms.txt` (format llmstxt.org) pour une origine absolue sans barre finale. `articles` :
 * les articles listés (tous ceux du site ; un test y met plus d'articles que le site n'en a).
 */
export function buildLlmsTxt(origin: string, articles: readonly LlmsTxtPage[] = llmsTxtArticles()) {
  const full = assemble(origin, [section(origin, "Articles", articles)]);
  if (
    full.length <= LLMS_TXT_REGROUP_ABOVE_CHARS &&
    articles.length <= LLMS_TXT_REGROUP_ABOVE_ARTICLES
  ) {
    return full;
  }
  const pivots = articles.filter((article) => LLMS_TXT_PIVOT_ARTICLES.includes(article.path));
  const others = articles.filter((article) => !LLMS_TXT_PIVOT_ARTICLES.includes(article.path));
  const titleOnly = [
    "## Optional",
    "",
    ...others.map((page) => `- [${page.title}](${origin}${page.path})`),
  ].join("\n");
  return assemble(origin, [section(origin, "Articles", pivots), titleOnly]);
}
