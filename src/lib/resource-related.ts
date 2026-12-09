import { RESOURCE_SUMMARIES, type ResourceSummary } from "@/lib/resource-articles";

/**
 * Sujets des articles, pour choisir les « articles liés » d'une page. Un sujet commun pèse plus
 * qu'une catégorie commune (la catégorie est large : la moitié des articles sont des
 * « fondamentaux »). Les sujets sont tenus ici plutôt que dans les fichiers JSON des articles : un
 * article ajouté sans sujet reste proposé, par sa catégorie puis par son ordre dans le registre.
 */
export type ResourceTopic =
  | "procedure"
  | "audience"
  | "avocat"
  | "documents"
  | "budget"
  | "financement"
  | "analyse"
  | "occupation"
  | "investissement"
  | "types-de-vente"
  | "terrain"
  | "apres-vente";

export const RESOURCE_TOPICS: Readonly<Record<string, readonly ResourceTopic[]>> = {
  "ventes-immobilieres-judiciaires": ["procedure", "audience", "documents", "budget"],
  "jour-audience-encheres-role-avocat": ["audience", "avocat", "procedure"],
  "apres-adjudication-surenchere-paiement-titre-vente": ["apres-vente", "budget", "procedure"],
  "ventes-notariales-domaniales-differences-tribunal": ["types-de-vente", "procedure"],
  "lire-cahier-conditions-vente-preparer-visite": ["documents", "analyse", "occupation"],
  "frais-vente-encheres-judiciaire": ["budget", "apres-vente"],
  "financer-achat-encheres-pret-delais": ["financement", "budget"],
  "prix-plafond-encheres-immobilieres": ["budget", "analyse", "audience"],
  "acheter-bien-occupe-encheres": ["occupation", "documents", "analyse"],
  "immeuble-rapport-encheres": ["investissement", "occupation", "analyse"],
  "analyser-opportunite-encheres": ["analyse", "documents", "investissement"],
  "saisie-immobiliere-etapes-vente-forcee-acheteur": ["procedure", "types-de-vente"],
  "licitation-vente-bien-indivis-encheres-acheteur": ["types-de-vente", "procedure"],
  "avocat-obligatoire-encherir-tribunal-choisir-mandat-cout": ["avocat", "audience", "budget"],
  "droit-de-preemption-encheres-commune-acheteur": ["apres-vente", "procedure", "terrain"],
  "garantie-10-pourcent-cheque-banque-caution-encheres": ["budget", "financement", "audience"],
  "copropriete-encheres-charges-assemblees": ["documents", "analyse", "budget"],
  "vente-encheres-immobiliere-reportee-retiree-annulee": ["procedure", "audience", "avocat"],
  "liquidation-judiciaire-vente-immeuble-entreprise-encheres": ["types-de-vente", "procedure"],
  "mise-a-prix-valeur-de-marche-dvf-lire-ecart-encheres": ["analyse", "budget"],
  "lire-plu-bien-vendu-encheres": ["terrain", "documents", "analyse"],
  "risques-georisques-avant-encherir": ["terrain", "analyse", "documents"],
  "adresse-parcelle-cadastre-encheres": ["terrain", "documents", "analyse"],
  "fiscalite-achat-encheres-occuper-louer-revendre": ["investissement", "budget", "apres-vente"],
  "glossaire-encheres-immobilieres": ["procedure", "documents", "audience"],
  "dpe-diagnostics-travaux-bien-energivore-plafond": [
    "documents",
    "analyse",
    "budget",
    "investissement",
  ],
  "acheter-maison-aux-encheres-etapes-frais-risques": ["procedure", "budget", "documents"],
  "adjudication-immobiliere-vente-par-adjudication": ["procedure", "audience", "apres-vente"],
  "immobilier-notaires-annonces-vente-interactive-encheres": ["types-de-vente"],
  "ventes-domaniales-etat-biens-immobiliers-mobiliers": ["types-de-vente"],
  "encheres-immobilieres-en-ligne-distance": ["types-de-vente", "audience", "avocat"],
  "ou-trouver-ventes-encheres-judiciaires-immobilieres": ["procedure", "documents", "audience"],
  "cahier-des-conditions-de-vente": ["documents", "occupation", "budget"],
  "ou-trouver-cahier-des-conditions-de-vente": ["documents", "procedure", "audience"],
  "clauses-cahier-conditions-vente-a-lire-en-premier": ["documents", "occupation", "budget"],
};

/** Nombre d'articles liés affichés au bas d'un article (deux rangées de trois cartes). */
export const RELATED_ARTICLES_SHOWN = 6;

const TOPIC_WEIGHT = 3;
const CATEGORY_WEIGHT = 1;

function topicsOf(slug: string): readonly ResourceTopic[] {
  return RESOURCE_TOPICS[slug] ?? [];
}

/**
 * Les articles les plus proches de `slug` : sujets partagés d'abord (3 points chacun), même
 * catégorie ensuite (1 point), puis l'ordre du registre. L'article lui-même n'en fait jamais
 * partie. Sans aucun point commun, l'ordre du registre décide, comme avant.
 */
export function relatedResources(
  slug: string,
  limit = 3,
  candidates: readonly ResourceSummary[] = RESOURCE_SUMMARIES,
): ResourceSummary[] {
  const current = candidates.find((item) => item.slug === slug);
  const topics = new Set(topicsOf(slug));
  return candidates
    .filter((item) => item.slug !== slug)
    .map((item, index) => {
      const shared = topicsOf(item.slug).filter((topic) => topics.has(topic)).length;
      const sameCategory = current != null && current.category === item.category ? 1 : 0;
      return { item, index, score: shared * TOPIC_WEIGHT + sameCategory * CATEGORY_WEIGHT };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map(({ item }) => item);
}

/**
 * Articles à lire avant de miser sur les ventes d'une page de département ou de tribunal : ce qui
 * se passe à l'audience et ce qu'il faut vérifier dans le dossier. Deux articles pris dans un
 * petit lot, selon un nombre propre à la page (le code du département, par exemple) : toutes les
 * pages ne reprennent pas les deux mêmes liens, et un article retiré du registre est sauté.
 */
const UNDERSTAND_POOL = [
  "avocat-obligatoire-encherir-tribunal-choisir-mandat-cout",
  "lire-cahier-conditions-vente-preparer-visite",
  "jour-audience-encheres-role-avocat",
  "frais-vente-encheres-judiciaire",
  "prix-plafond-encheres-immobilieres",
  "saisie-immobiliere-etapes-vente-forcee-acheteur",
] as const;

/** Nombre stable tiré de l'identifiant d'une page : le même d'un rendu à l'autre. */
function seedHash(seed: string): number {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash;
}

/**
 * Brasse les bits d'un `seedHash`. Sans cela, le reste de la division par le nombre d'articles ne
 * dépend que du dernier caractère d'un identifiant court dès que ce nombre vaut 31, le multiplicateur
 * de `seedHash` : avec 31 articles, les pages de département (« 33 », « 75 »…) ne renverraient que
 * vers une dizaine d'entre eux.
 */
function scramble(hash: number): number {
  let mixed = hash;
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x85ebca6b);
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
  return (mixed ^ (mixed >>> 16)) >>> 0;
}

export function understandingResources(
  seed: string,
  candidates: readonly ResourceSummary[] = RESOURCE_SUMMARIES,
): ResourceSummary[] {
  const available = UNDERSTAND_POOL.map((slug) =>
    candidates.find((item) => item.slug === slug),
  ).filter((item): item is ResourceSummary => item != null);
  if (available.length <= 2) return available;
  const hash = seedHash(seed);
  const first = hash % available.length;
  // Le second est toujours distinct du premier et ne dépend que de la page : stable d'un rendu à l'autre.
  const second =
    (first + 1 + (Math.floor(hash / available.length) % (available.length - 1))) % available.length;
  return [available[first], available[second]];
}

/**
 * Articles du blog proposés en plus sur les pages que les moteurs explorent le plus (fiches de
 * vente, pages de tribunal et de département) : `limit` articles qui se suivent dans le registre, à
 * partir d'un rang propre à la page. Chaque article du blog reçoit ainsi des liens d'autant de
 * pages que les autres, au lieu des deux ou trois mêmes articles liés partout (au 25/11/2026,
 * Google n'avait jamais exploré 14 articles sur 30, faute de liens depuis les pages qu'il visite).
 * Le guide pilier, déjà lié par ces pages, et les articles de `exclude` n'en font jamais partie.
 */
export function rotatingResources(
  seed: string,
  limit: number,
  exclude: readonly string[] = [],
  candidates: readonly ResourceSummary[] = RESOURCE_SUMMARIES,
): ResourceSummary[] {
  const pool = candidates.filter(
    (item) => item.href.startsWith("/ressources/") && !exclude.includes(item.slug),
  );
  const start = scramble(seedHash(seed)) % Math.max(pool.length, 1);
  return Array.from(
    { length: Math.min(limit, pool.length) },
    (_, index) => pool[(start + index) % pool.length],
  );
}

/**
 * « Pour comprendre » d'une page de tribunal ou de département : les deux articles du lot
 * `understandingResources`, puis un troisième pris dans tout le blog (`rotatingResources`).
 */
export function understandingAndRotatingResources(seed: string): ResourceSummary[] {
  const understanding = understandingResources(seed);
  return [
    ...understanding,
    ...rotatingResources(
      seed,
      1,
      understanding.map((item) => item.slug),
    ),
  ];
}
