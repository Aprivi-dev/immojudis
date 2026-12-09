/**
 * Chemins dont un segment est un jeton ou un identifiant d'accès (lien de partage, lien personnel
 * de dépôt d'informations) : il n'est jamais transmis. `/contribuer` est de plus exclu de la mesure
 * (`ANALYTICS_EXCLUDED_PATHS`) ; ce masque est la seconde ligne de défense.
 *
 * Module à part parce que Google Analytics (`google-analytics.ts`) et Vercel
 * (`audience-before-send.ts`) l'emploient tous deux, chacun chargé à la demande : le mettre dans un
 * module du JavaScript initial alourdirait chaque page.
 */
const TOKEN_PATHS = [
  /^(\/reports\/shared\/)[^/]+/,
  /^(\/comparaisons\/)[^/]+/,
  /^(\/contribuer\/)[^/]+/,
];

/** Chemin dont chaque jeton de `TOKEN_PATHS` est remplacé par `[jeton]`. */
export function maskAnalyticsTokenPath(pathname: string): string {
  let path = pathname;
  for (const pattern of TOKEN_PATHS) path = path.replace(pattern, "$1[jeton]");
  return path;
}
