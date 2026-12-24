import { ALERT_REQUEST_PARAM } from "@/lib/alert-request";
import { maskAnalyticsTokenPath } from "@/lib/analytics-token-paths";
import { isAudienceOptedOut } from "@/lib/audience-opt-out";
import { isAnalyticsExcludedPath } from "@/lib/google-analytics-state";
import { isSalesDefaultPath } from "@/lib/sales-isr";

const SALE_PATH = /^\/sales\/[^/]+/;
const SALE_PATH_PLACEHOLDER = "/sales/[id]";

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
 *   `/auth/confirmer` dont l'adresse porte un jeton à usage unique) ; ailleurs, l'adresse complète
 *   part, fiche de vente comprise, sans la marque d'une alerte demandée (`ALERT_REQUEST_PARAM`).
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
  if (path === url.pathname && !url.searchParams.has(ALERT_REQUEST_PARAM)) return event;
  url.pathname = path;
  url.searchParams.delete(ALERT_REQUEST_PARAM);
  return { ...event, url: url.href };
}
