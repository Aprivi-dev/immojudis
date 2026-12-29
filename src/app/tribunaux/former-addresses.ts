/**
 * Anciennes adresses de pages de tribunaux, par code ou par nom court, que des moteurs gardent encore
 * alors qu'elles redirigent (308) vers l'adresse lisible. `/tribunaux/sitemap.xml` les signale pour
 * qu'elles soient relues ; ce sont des adresses à oublier, elles n'entrent pas dans `/sitemap.xml`.
 *
 * TEMPORAIRE, à retirer le 31/03/2027 : supprimer ce fichier, `sitemap.ts` à côté et sa ligne dans
 * `src/app/robots.txt/rules.ts`. Les redirections, elles, restent (`legacyTribunalRedirectPath`).
 */
const FORMER_CODE_NUMBERS = [
  52, 54, 55, 58, 60, 61, 69, 76, 88, 90, 96, 98, 99, 100, 101, 102, 103, 104, 111, 118, 121, 135,
  140, 144, 154, 162, 177, 185, 188, 192, 195, 196, 198, 200, 201, 202, 206,
];
const FORMER_SHORT_NAMES = ["bergerac", "dax", "perigueux"];

export const FORMER_TRIBUNAL_SLUGS: readonly string[] = [
  ...FORMER_CODE_NUMBERS.map((number) => `justice-tj-1-${number}`),
  ...FORMER_SHORT_NAMES,
];

/** Jour où ces adresses ont commencé à rediriger vers les adresses lisibles. */
export const FORMER_TRIBUNAL_ADDRESSES_REDIRECTED_ON = "2026-11-01";
