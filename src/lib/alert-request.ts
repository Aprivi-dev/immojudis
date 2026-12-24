/**
 * Marque d'adresse d'une alerte demandée sans compte : `/sales?<critères>&alerte=demandee`. Elle suit
 * le lien de confirmation de l'email, qui peut s'ouvrir dans un autre navigateur que celui de la
 * demande, où la trace locale (`pending-alert.ts`) n'existe pas.
 *
 * Elle ne dit que « proposer l'alerte de cette recherche » : ni nom, ni fréquence, ni choix d'email.
 * N'importe qui peut fabriquer une telle adresse ; elle ne crée donc rien et ne vaut jamais
 * consentement. Les critères sont ceux de l'adresse, lus par `validateSalesSearch`.
 */
export const ALERT_REQUEST_PARAM = "alerte";
const ALERT_REQUEST_VALUE = "demandee";

export function isAlertRequested(params: URLSearchParams): boolean {
  return params.get(ALERT_REQUEST_PARAM) === ALERT_REQUEST_VALUE;
}

/** Coupe au premier `?` : un critère peut en contenir un autre, non encodé. */
function splitHref(href: string): [path: string, params: URLSearchParams] {
  const mark = href.indexOf("?");
  return mark < 0
    ? [href, new URLSearchParams()]
    : [href.slice(0, mark), new URLSearchParams(href.slice(mark + 1))];
}

/** `href` (comme pour `withoutAlertRequest`) : un chemin du site, sans fragment. */
export function withAlertRequest(href: string): string {
  const [path, params] = splitHref(href);
  params.set(ALERT_REQUEST_PARAM, ALERT_REQUEST_VALUE);
  return `${path}?${params}`;
}

export function withoutAlertRequest(href: string): string {
  const [path, params] = splitHref(href);
  if (!params.has(ALERT_REQUEST_PARAM)) return href;
  params.delete(ALERT_REQUEST_PARAM);
  return params.size > 0 ? `${path}?${params}` : path;
}
