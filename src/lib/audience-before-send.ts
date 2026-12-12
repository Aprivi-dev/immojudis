import { maskAnalyticsTokenPath } from "@/lib/analytics-token-paths";
import { isAudienceOptedOut } from "@/lib/audience-opt-out";
import { isAnalyticsExcludedPath } from "@/lib/google-analytics-state";

/**
 * Fiche d'une vente (`/sales/<identifiant>`, sous-chemins compris) : un événement de parcours en
 * part avec `/sales/[id]`, jamais avec l'identifiant de la vente (« Mesure et performance » du
 * registre des traitements). Les pages vues gardent l'adresse de la fiche.
 */
const SALE_PATH = /^\/sales\/[^/]+/;
const SALE_PATH_PLACEHOLDER = "/sales/[id]";

/**
 * Dernier filtre avant un envoi à Vercel Analytics ou Speed Insights : rien ne part si le visiteur
 * s'est opposé à la mesure. Depuis une page de `ANALYTICS_EXCLUDED_PATHS` (la même liste que Google
 * Analytics : espaces connectés, administration, dépôt privé, droits, et `/auth/confirmer` dont
 * l'adresse porte un jeton à usage unique), ni page vue ni mesure de performance ; un événement de
 * parcours (`type: "event"`, par exemple l'inscription envoyée depuis `/login`) part avec le seul
 * chemin, sans paramètre. Depuis une fiche de vente, un événement de parcours part avec le chemin
 * `/sales/[id]`, sans paramètre (`SALE_PATH`). Le jeton des liens partagés
 * (`maskAnalyticsTokenPath`) n'est jamais transmis. Une adresse illisible n'est pas envoyée.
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
  if (isAnalyticsExcludedPath(url.pathname)) {
    return event.type === "event" ? { ...event, url: `${url.origin}${path}` } : null;
  }
  if (event.type === "event" && SALE_PATH.test(path)) {
    return { ...event, url: `${url.origin}${path.replace(SALE_PATH, SALE_PATH_PLACEHOLDER)}` };
  }
  if (path === url.pathname) return event;
  url.pathname = path;
  return { ...event, url: url.href };
}
