import { ALERT_REQUEST_PARAM } from "@/lib/alert-request";
import { maskAnalyticsTokenPath } from "@/lib/analytics-token-paths";
import { isAudienceOptedOut } from "@/lib/audience-opt-out";
import { isAnalyticsExcludedPath } from "@/lib/google-analytics-state";
import { isSalesDefaultPath } from "@/lib/sales-isr";

/**
 * Critères de la recherche qui décrivent une personne plutôt qu'un marché, sous tous les noms que
 * `validateSalesSearch` accepte : texte libre, adresse saisie dans « autour de », rayon, et cadre de
 * la carte, qui se centre sur le lieu cherché. La liste est ici, et non dans `search-url-state.ts`,
 * pour ne pas charger la recherche avec les scripts de Vercel ; `audience-before-send.test.ts` échoue
 * si un paramètre lu là-bas n'est classé nulle part.
 */
export const PRIVATE_SEARCH_PARAMS = [
  "query",
  "q",
  "keywords",
  "aroundAddress",
  "around_address",
  "aroundRadius",
  "around_radius",
  "bbox",
  "viewport",
] as const;

const REMOVED_PARAMS: readonly string[] = [ALERT_REQUEST_PARAM, ...PRIVATE_SEARCH_PARAMS];

const SALE_PATH = /^\/sales\/[^/]+/;
const SALE_PATH_PLACEHOLDER = "/sales/[id]";

/** Adresses imbriquées examinées ; le site en imbrique deux (`/bienvenue?retour=` d'une fiche). */
const MAX_NESTED_ADDRESSES = 5;
/** `?` encore encodé, une ou plusieurs fois, dans une valeur déjà décodée. */
const ENCODED_QUESTION_MARK = /%(?:25)*3f/i;

/**
 * Retire `REMOVED_PARAMS` de `params`, y compris des adresses qu'un paramètre transporte (`from` d'une
 * fiche, `retour` de `/bienvenue`). Un paramètre dont l'adresse ne se lit pas ainsi est retiré en
 * entier : plus de `MAX_NESTED_ADDRESSES` niveaux, ou `?` encore encodé. Renvoie vrai si quelque chose
 * a été retiré.
 */
function removeUnsentParams(params: URLSearchParams, depth = 0): boolean {
  let removed = false;
  for (const name of REMOVED_PARAMS) {
    if (!params.has(name)) continue;
    params.delete(name);
    removed = true;
  }
  for (const [name, value] of [...params]) {
    const [address] = value.split("?", 1);
    const nestedAddress = address.length < value.length;
    if (ENCODED_QUESTION_MARK.test(address) || (nestedAddress && depth === MAX_NESTED_ADDRESSES)) {
      params.delete(name);
      removed = true;
      continue;
    }
    if (!nestedAddress) continue;
    const nested = new URLSearchParams(value.slice(address.length + 1));
    if (!removeUnsentParams(nested, depth + 1)) continue;
    params.set(name, address + (nested.size > 0 ? `?${nested}` : ""));
    removed = true;
  }
  return removed;
}

/**
 * Dernier filtre avant un envoi à Vercel Analytics ou Speed Insights. Rien ne part si le visiteur
 * s'est opposé à la mesure, ni quand l'adresse est illisible. Le jeton des liens partagés
 * (`maskAnalyticsTokenPath`) n'est jamais transmis.
 *
 * - Événement de parcours (`type: "event"`), depuis n'importe quelle page : il part avec l'origine
 *   et le chemin seuls, sans paramètre ni fragment. Depuis une fiche de vente (`/sales/<id>`,
 *   sous-chemins compris), le chemin devient `/sales/[id]`, jamais l'identifiant de la vente
 *   (« Mesure et performance » du registre des traitements) ; les variantes internes du catalogue
 *   (`isSalesDefaultPath`) ne sont pas des fiches et gardent leur chemin.
 * - Page vue et mesure de performance : aucune depuis une page de `ANALYTICS_EXCLUDED_PATHS` (la
 *   même liste que Google Analytics : espaces connectés, administration, dépôt privé, droits, et
 *   `/auth/confirmer` dont l'adresse porte un jeton à usage unique) ; ailleurs, l'adresse
 *   part, fiche de vente et fragment (une ancre de la page) compris, sans la marque d'une alerte
 *   demandée (`ALERT_REQUEST_PARAM`) ni les critères personnels d'une recherche
 *   (`PRIVATE_SEARCH_PARAMS`), quelle que soit la page. La commune, le département et les autres
 *   filtres restent.
 *
 * Chargé avec les scripts de Vercel (voir `AudienceMeasurement`), hors du JavaScript initial.
 */
export function audienceBeforeSend<T extends { type: string; url: string }>(event: T): T | null {
  if (isAudienceOptedOut()) return null;
  let url: URL;
  try {
    url = new URL(event.url, "https://immojudis.invalid");
  } catch {
    return null;
  }
  const path = maskAnalyticsTokenPath(url.pathname);
  if (event.type === "event") {
    const eventPath = isSalesDefaultPath(path)
      ? path
      : path.replace(SALE_PATH, SALE_PATH_PLACEHOLDER);
    return { ...event, url: `${url.origin}${eventPath}` };
  }
  if (isAnalyticsExcludedPath(url.pathname)) return null;
  const removed = removeUnsentParams(url.searchParams);
  if (path === url.pathname && !removed) return event;
  url.pathname = path;
  return { ...event, url: url.href };
}
