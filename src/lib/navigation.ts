import type { AccountType } from "@/lib/account";
import { OBSERVATORY_PATH, OBSERVATORY_TITLE } from "@/lib/observatory";

export const RESOURCES_PATH = "/ressources";
export const OFFERS_PATH = "/offres";

/** Paramètre de `/offres` qui porte la fiche d'où l'on vient, à retrouver après le paiement. */
export const OFFERS_SALE_PARAM = "retour";

/** La page des offres, ouverte depuis la fiche d'une vente ; `anchor` : `#tarifs` pour les prix. */
export function offersPathFromSale(saleId: string, anchor: "" | "#tarifs" = ""): string {
  const search = new URLSearchParams({ [OFFERS_SALE_PARAM]: saleDetailPath(saleId) });
  return `${OFFERS_PATH}?${search}${anchor}`;
}

/**
 * Adresse de « Préparer une enchère », seule valeur : `PREPARATION_PATH` (`auction-preparation.ts`)
 * la reprend. Elle est ici et non là-bas : importer ce module-là chargerait les articles dans le
 * JavaScript de chaque page.
 */
export const PREPARATION_HREF = "/preparer-une-enchere";

export type SiteLink = { readonly href: string; readonly label: string };

/** Annuaire des avocats : page de la rubrique « Préparer une enchère » et onglet d'un compte pro. */
export const LAWYERS_LINK: SiteLink = { href: "/avocats", label: "Annuaire des avocats" };

/**
 * Pages que les liens globaux (en-tête, onglets, menu, pied de page, accueil) ne préchargent pas.
 * `/sales` et `/annonce-exemple` sont rendues à la demande (elles lisent les paramètres de la
 * requête ou la date du jour) : sinon chaque page vue déclenche autant d'appels serveur que de
 * liens à l'écran. `/login` chargerait le client Supabase (environ 65 Ko compressés) pour chaque
 * visiteur. La page se charge au clic.
 */
const DYNAMIC_PAGE_PATHS: ReadonlySet<string> = new Set(["/sales", "/annonce-exemple", "/login"]);

/**
 * Valeur de la propriété `prefetch` de `<Link>` : `false` pour une page de la liste ci-dessus
 * (l'ancre `#…` d'un lien n'entre pas en compte), sinon le défaut.
 */
export function linkPrefetch(href: string): false | undefined {
  return DYNAMIC_PAGE_PATHS.has(href.split("#")[0]) ? false : undefined;
}

type SiteSectionId = "chercher" | "preparer" | "marche" | "offres";

/**
 * Rubrique du site : `label` dans l'en-tête et le pied de page, `tabLabel` dans la barre d'onglets
 * mobile. `links` : ses pages, la première étant celle où mène la rubrique.
 */
export interface SiteSection {
  readonly id: SiteSectionId;
  readonly label: string;
  readonly tabLabel: string;
  readonly links: readonly [SiteLink, ...SiteLink[]];
}

export const SEARCH_SECTION: SiteSection = {
  id: "chercher",
  label: "Chercher",
  tabLabel: "Chercher",
  links: [
    { href: "/sales", label: "Toutes les ventes" },
    { href: "/ventes-encheres-immobilieres", label: "Par département" },
    { href: "/audiences-a-venir", label: "Audiences à venir" },
    { href: "/tribunaux", label: "Tribunaux" },
  ],
};

export const PREPARATION_SECTION: SiteSection = {
  id: "preparer",
  label: "Préparer une enchère",
  tabLabel: "Préparer",
  links: [
    { href: PREPARATION_HREF, label: "Les étapes d’une enchère" },
    { href: RESOURCES_PATH, label: "Ressources" },
    { href: "/ventes-immobilieres-judiciaires", label: "Guide des ventes judiciaires" },
    { href: "/simulateur-frais-encheres", label: "Simulateur de frais" },
    LAWYERS_LINK,
    { href: "/comment-ca-marche", label: "Comment ça marche" },
  ],
};

const MARKET_SECTION: SiteSection = {
  id: "marche",
  label: "Marché",
  tabLabel: "Marché",
  links: [
    { href: OBSERVATORY_PATH, label: OBSERVATORY_TITLE },
    { href: "/methode-ecart-marche", label: "Méthode de l’écart avec le marché" },
    { href: "/methode-pepites", label: "Méthode Pépite" },
  ],
};

export const OFFERS_SECTION: SiteSection = {
  id: "offres",
  label: "Offres",
  tabLabel: "Offres",
  links: [{ href: OFFERS_PATH, label: "Offres" }],
};

/**
 * Les quatre rubriques du site, seule liste de leurs pages : l'en-tête (et ses sous-menus), le
 * menu mobile, la barre d'onglets et le pied de page la reprennent.
 */
export const SITE_SECTIONS: readonly SiteSection[] = [
  SEARCH_SECTION,
  PREPARATION_SECTION,
  MARKET_SECTION,
  OFFERS_SECTION,
];

export function sectionPaths(section: SiteSection): string[] {
  return section.links.map((link) => link.href);
}

/** Vrai quand `pathname` est la page `href` ou une page en dessous. */
export function isCurrentPath(pathname: string | null, href: string): boolean {
  return pathname !== null && (pathname === href || pathname.startsWith(`${href}/`));
}

/**
 * L'entrée de `items` qui couvre `pathname` au plus près (chemin couvrant le plus long) : une
 * seule rubrique ou un seul onglet est marqué courant, même quand deux chemins se recouvrent
 * (`/compte` et `/compte/ventes-debloquees`).
 */
export function currentItem<T>(
  pathname: string | null,
  items: readonly T[],
  pathsOf: (item: T) => readonly string[],
): T | undefined {
  let best: T | undefined;
  let bestLength = 0;
  for (const item of items) {
    for (const path of pathsOf(item)) {
      if (path.length > bestLength && isCurrentPath(pathname, path)) {
        best = item;
        bestLength = path.length;
      }
    }
  }
  return best;
}

/**
 * `aria-current` du lien vers `href`, quand `currentItem` l'a désigné (`current`) : « page » sur
 * cette page même, « true » sur une page qu'il contient (sa rubrique, une sous-page). Une page
 * n'est ainsi annoncée « page » que par les liens qui y mènent exactement.
 */
export function ariaCurrent(
  pathname: string | null,
  href: string,
  current: boolean,
): "page" | "true" | undefined {
  if (!current) return undefined;
  return pathname === href ? "page" : "true";
}

/** Console d'administration : elle a sa propre barre latérale, sans en-tête ni onglets du site. */
export function isAdminPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

/** Qui navigue : les onglets mobiles et le raccourci personnel de l'en-tête en dépendent. */
export type NavigationAudience = "visitor" | "investor" | "professional";

export function navigationAudience(
  signedIn: boolean,
  accountType: AccountType,
): NavigationAudience {
  if (!signedIn) return "visitor";
  return accountType === "b2b" ? "professional" : "investor";
}

/**
 * Onglet de la barre mobile (la liste par compte est dans `site-tabs.ts`, chargée avec la barre
 * seulement) : `paths`, les pages où il est marqué courant.
 */
export interface SiteTab {
  readonly id: SiteSectionId | "mes-ventes" | "publications" | "annuaire" | "compte" | "connexion";
  readonly href: string;
  readonly label: string;
  readonly paths: readonly string[];
}

export const UNLOCKED_SALES_PATH = "/compte/ventes-debloquees";

/**
 * Raccourci personnel d'une personne connectée (onglet mobile et lien de l'en-tête). « Mes ventes »
 * mène aux favoris, la page qui réunit aujourd'hui les ventes suivies, et couvre toutes les pages
 * de `MY_SALES_LINKS` ; aucun compteur.
 */
export function personalTab(audience: Exclude<NavigationAudience, "visitor">): SiteTab {
  return audience === "professional"
    ? { id: "publications", href: "/espace-pro", label: "Mes publications", paths: ["/espace-pro"] }
    : {
        id: "mes-ventes",
        href: MY_SALES_LINKS[0].href,
        label: "Mes ventes",
        paths: MY_SALES_LINKS.map((link) => link.href),
      };
}

/** Pages d'information, reprises dans le menu mobile et le pied de page. */
export const SITE_INFO_LINKS: readonly SiteLink[] = [
  { href: "/a-propos", label: "À propos" },
  { href: "/contact", label: "Contact" },
];

/**
 * Fonction de rétractation en ligne : adresse et libellé repris par chaque renvoi du site et des emails
 * (en tête de la ligne légale du pied de page et des informations légales du menu mobile).
 */
export const WITHDRAWAL_PAGE_LINK: SiteLink = {
  href: "/renoncer-au-contrat",
  label: "Renoncer au contrat ici",
};

export const SITE_LEGAL_LINKS: readonly SiteLink[] = [
  WITHDRAWAL_PAGE_LINK,
  { href: "/legal", label: "Mentions légales" },
  { href: "/conditions-generales", label: "Conditions générales" },
  { href: "/privacy", label: "Confidentialité" },
  { href: "/classement-des-annonces", label: "Classement des annonces" },
  { href: "/mes-droits", label: "Mes droits" },
];

/** `hideForAnalysis` : l'entrée n'a de sens que pour un compte qui débloque ses ventes une à une. */
export type AccountLink = SiteLink & { readonly hideForAnalysis?: boolean };

/** Pages de l'espace personnel qui suivent des ventes : « Mes ventes » les couvre toutes. */
const MY_SALES_LINKS: readonly [AccountLink, ...AccountLink[]] = [
  { href: "/favoris", label: "Mes ventes" },
  { href: "/alertes", label: "Mes alertes" },
  { href: UNLOCKED_SALES_PATH, label: "Mes ventes débloquées", hideForAnalysis: true },
  { href: "/comparaisons", label: "Mes comparaisons" },
];

/** Page du compte : entrée « Mon compte » du menu et onglet « Compte » de la barre mobile. */
export const ACCOUNT_PAGE_LINK: SiteLink = { href: "/compte", label: "Mon compte" };

export const ACCOUNT_LINKS: readonly AccountLink[] = [...MY_SALES_LINKS, ACCOUNT_PAGE_LINK];

/**
 * Les entrées du menu « Mon compte » à afficher. « Mes ventes débloquées » n'apparaît que pour un
 * compte dont l'offre est connue et n'ouvre pas déjà toutes les ventes (`false`, pas `undefined`).
 */
export function visibleAccountLinks(
  links: readonly AccountLink[],
  hasAnalysisAccess: boolean | undefined,
): SiteLink[] {
  return links
    .filter((link) => !link.hideForAnalysis || hasAnalysisAccess === false)
    .map(({ href, label }) => ({ href, label }));
}

export function accountLinksFor(hasAnalysisAccess: boolean | undefined): SiteLink[] {
  return visibleAccountLinks(ACCOUNT_LINKS, hasAnalysisAccess);
}

/**
 * Pourquoi la personne arrive sur la page de connexion : sert au bandeau d'explication.
 * `mes-favoris` et `mes-alertes` : une page de l'espace personnel demandée sans être connecté
 * (à la différence de `favori` et `alerte`, qui suivent un clic sur un cœur ou une cloche).
 * `exemple` : l'inscription proposée à la fin de l'annonce exemple (`/annonce-exemple`).
 * `rapport` : l'inscription proposée au destinataire d'un rapport partagé (`/reports/shared/<jeton>`).
 * `simulateur` : l'inscription proposée sous le simulateur de frais (`/simulateur-frais-encheres`).
 */
export const LOGIN_REASONS = [
  "alerte",
  "favori",
  "export",
  "offre",
  "ouverture",
  "fiche",
  "mes-favoris",
  "mes-alertes",
  "exemple",
  "rapport",
  "simulateur",
  "renoncer",
] as const;
export type LoginReason = (typeof LOGIN_REASONS)[number];

export function loginReason(value: unknown): LoginReason | undefined {
  return LOGIN_REASONS.find((reason) => reason === value);
}

/**
 * Adresse de connexion qui ramène la personne sur la page d'où elle vient. Elle ouvre par défaut
 * « Créer un compte » (`mode=investor`) : un visiteur qui touche un cœur ou une cloche n'a pas
 * encore de compte. `reason` explique l'action qui a déclenché le détour.
 *
 * RÈGLE LIÉE : `returnTo` est transmis tel quel, sans validation. `/login` valide TOUJOURS son
 * `redirect` à la lecture (`safeRedirect`, règle `sameSitePath`) : une adresse extérieure, piégée
 * (`/.//evil`) ou vers `/login` y est ignorée. Une seconde copie de la règle ici alourdirait le
 * JavaScript initial de chaque page (budget `example`).
 */
export function loginPathWithRedirect(
  returnTo: string | null | undefined,
  options: { mode?: LoginPageMode; reason?: LoginReason } = {},
): string {
  const { mode = "investor", reason } = options;
  const query = new URLSearchParams();
  if (returnTo) query.set("redirect", returnTo);
  if (mode !== "login") query.set("mode", mode);
  if (reason) query.set("reason", reason);
  const serialized = query.toString();
  return serialized ? `/login?${serialized}` : "/login";
}

export type LoginPageMode = "login" | "investor" | "professional";

export function loginPageMode(value: unknown): LoginPageMode {
  return value === "investor" || value === "professional" ? value : "login";
}

const RETURN_BASE = "http://immojudis.local";

/**
 * Pages privées ou de liste, sans paramètre, d'où l'on ouvre une fiche et où « Retour » ramène.
 * Les pages d'un tribunal, d'un département et d'une comparaison partagée sont reconnues à part
 * (voir `TRIBUNAL_RETURN_PATH`, `DEPARTMENT_RETURN_PATH` et `SHARED_COMPARISON_RETURN_PATH`).
 */
const FIXED_RETURN_PATHS: ReadonlySet<string> = new Set([
  "/favoris",
  "/alertes",
  "/comparaisons",
  "/audiences-a-venir",
  UNLOCKED_SALES_PATH,
]);

/** Adresse du tribunal : minuscules, chiffres et tirets (voir `tribunalSlug`). */
const TRIBUNAL_RETURN_PATH = /^\/tribunaux\/[a-z0-9][a-z0-9-]*$/;

/**
 * Page d'un département (`/ventes-encheres-immobilieres/gironde`) : minuscules, chiffres et tirets
 * (voir `departmentSlug`). L'index des départements ne liste aucune vente : il n'est pas une origine.
 */
const DEPARTMENT_RETURN_PATH = /^\/ventes-encheres-immobilieres\/[a-z0-9][a-z0-9-]*$/;

/** Comparaison partagée (`/comparaisons/<jeton>`) : le jeton de 32 caractères du lien de partage. */
const SHARED_COMPARISON_RETURN_PATH = /^\/comparaisons\/[A-Za-z0-9_-]{32}$/;

const PATTERN_RETURN_PATHS: readonly RegExp[] = [
  TRIBUNAL_RETURN_PATH,
  DEPARTMENT_RETURN_PATH,
  SHARED_COMPARISON_RETURN_PATH,
];

/**
 * Origine acceptée pour le « Retour » d'une fiche (`?from=`). Validation stricte : le catalogue
 * (`/sales`, avec sa recherche) ou l'une des pages reconnues ci-dessus, rien d'autre (ni autre
 * origine, ni ancre, ni paramètre sur les pages hors catalogue). Une adresse reconstruite à partir
 * de l'URL analysée est rendue, jamais la chaîne reçue.
 */
export function safeSalesReturnTo(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/")) return undefined;

  let url: URL;
  try {
    // `//[` et autres adresses illisibles lèvent : refusées, sans faire planter la fiche.
    url = new URL(value, RETURN_BASE);
  } catch {
    return undefined;
  }
  if (url.origin !== RETURN_BASE || url.hash) return undefined;
  if (url.pathname === "/sales") return `${url.pathname}${url.search}`;
  if (url.search) return undefined;
  if (
    FIXED_RETURN_PATHS.has(url.pathname) ||
    PATTERN_RETURN_PATHS.some((pattern) => pattern.test(url.pathname))
  ) {
    return url.pathname;
  }
  return undefined;
}

/**
 * Une origine validée par `safeSalesReturnTo` est-elle une recherche du catalogue (`/sales`, avec ou
 * sans critères) ? Les autres origines acceptées (favoris, tribunal…) n'ont ni carte de vente à
 * retrouver ni liste de résultats.
 */
export function isCatalogueReturn(safe: string | undefined): safe is string {
  return safe === "/sales" || safe?.startsWith("/sales?") === true;
}

/**
 * Paramètre de la carte ouverte sur `/sales` (`?map=true`) : un choix d'affichage, qui ne change ni
 * les résultats ni leur ordre. `validateSalesSearch` le lit sous le même nom (`search.map`).
 */
export const SALES_MAP_PARAM = "map";

/**
 * Libellé du lien « Retour » d'une fiche selon la page d'origine : la carte quand la recherche
 * d'origine l'affichait (`map=true`), sinon la liste. Une origine inconnue ou refusée donne le
 * libellé par défaut.
 */
export function salesReturnLabel(returnTo: string | null | undefined): string {
  const safe = returnTo ? safeSalesReturnTo(returnTo) : undefined;
  if (!safe) return "Retour aux ventes";
  const url = new URL(safe, RETURN_BASE);
  if (url.pathname === "/favoris") return "Retour à mes ventes";
  if (url.pathname === "/alertes") return "Retour à mes alertes";
  if (url.pathname === "/comparaisons") return "Retour à mes comparaisons";
  if (url.pathname === "/audiences-a-venir") return "Retour aux audiences";
  if (url.pathname === UNLOCKED_SALES_PATH) return "Retour à mes ventes débloquées";
  if (TRIBUNAL_RETURN_PATH.test(url.pathname)) return "Retour au tribunal";
  if (DEPARTMENT_RETURN_PATH.test(url.pathname)) return "Retour aux ventes du département";
  if (SHARED_COMPARISON_RETURN_PATH.test(url.pathname)) return "Retour à la comparaison";
  const map = url.searchParams.get(SALES_MAP_PARAM);
  return map === "true" || map === "1" ? "Retour à la carte" : "Retour aux ventes";
}

/** Paramètre de la fiche qui porte sa page d'origine (`/sales/<id>?from=…`), lu pour son « Retour ». */
export const SALE_RETURN_PARAM = "from";

export function saleDetailPath(saleId: string, returnTo?: string): string {
  const path = `/sales/${encodeURIComponent(saleId)}`;
  const safeReturnTo = safeSalesReturnTo(returnTo);
  // The plain catalogue is where "back" leads by default: a `?from=/sales` on every card would
  // only multiply the URLs of each sale for crawlers (and for the cache).
  if (!safeReturnTo || safeReturnTo === "/sales") return path;

  const search = new URLSearchParams({ [SALE_RETURN_PARAM]: safeReturnTo });
  return `${path}?${search.toString()}`;
}

/** Préfixe de l'ancre d'une carte du catalogue : `id="sale-card-<id>"` (voir `SearchResults`). */
export const SALE_CARD_ANCHOR_PREFIX = "sale-card-";

/** Ancre du début de la liste de `/sales` : la section des résultats (`SearchPage`). */
export const SALES_RESULTS_ID = "sales-results";

/**
 * Ancre de la fin de la liste de `/sales` : sa pagination (`SearchPagination`), cible du lien
 * d'évitement « Aller à la pagination ».
 */
export const SALES_PAGINATION_ID = "sales-pagination";

/**
 * Adresse du lien « Retour aux ventes » d'une fiche : la recherche d'origine, ouverte sur la carte
 * de cette vente (ancre `#sale-card-<id>`). Le catalogue y défile une fois la liste affichée (voir
 * `useRestoreSaleCard`). L'identifiant de la fiche est celui de la carte : rien d'autre n'est à
 * transmettre dans l'origine (`?from=`). Une origine qui n'est pas une recherche du catalogue (page
 * d'exemple, par exemple) est rendue telle quelle ; une page d'origine acceptée hors catalogue
 * (favoris, tribunal, département, audiences…) l'est sans ancre.
 */
export function salesReturnHref(returnTo: string | null | undefined, saleId: string): string {
  const base = returnTo ? safeSalesReturnTo(returnTo) : "/sales";
  if (!base) return returnTo ?? "/sales";
  // Les autres pages d'origine (favoris, tribunal…) n'ont pas de carte de vente à retrouver.
  if (!isCatalogueReturn(base)) return base;
  return `${base}#${SALE_CARD_ANCHOR_PREFIX}${encodeURIComponent(saleId)}`;
}

/**
 * « Comparer » d'une fiche : retour au catalogue (avec ses critères quand on en vient) et la vente
 * ajoutée à la comparaison par `?comparer=` (`COMPARE_SALE_PARAM`, lu par `SearchPage`). Le nom du
 * paramètre est écrit ici en clair pour ne pas charger le module de comparaison avec la navigation.
 */
export function salesCompareHref(returnTo: string | null | undefined, saleId: string): string {
  const safe = returnTo ? safeSalesReturnTo(returnTo) : undefined;
  const base = isCatalogueReturn(safe) ? safe : "/sales";
  const url = new URL(base, RETURN_BASE);
  url.searchParams.set("comparer", saleId);
  return `${url.pathname}${url.search}#${SALE_CARD_ANCHOR_PREFIX}${encodeURIComponent(saleId)}`;
}

export type SearchValue = string | number | boolean | null | undefined;

/**
 * Adds a query string to a path. Empty values (`undefined`, `null`, `""`) are left out, so a
 * filter that is not set never shows up in the URL.
 */
export function pathWithSearch(path: string, search?: Record<string, SearchValue>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    query.set(key, String(value));
  }
  const serialized = query.toString();
  return serialized ? `${path}?${serialized}` : path;
}

/**
 * Reads a query string into a plain record. When a key is repeated the last value wins, the
 * same rule the server pages apply to `searchParams`. Values stay strings: validators own the
 * numeric conversion, so postal codes and department numbers keep their leading zero.
 */
export function searchParamsToRecord(searchParams: {
  forEach(callback: (value: string, key: string) => void): void;
}): Record<string, string> {
  const record: Record<string, string> = {};
  searchParams.forEach((value, key) => {
    record[key] = value;
  });
  return record;
}
