/**
 * Observatoire des adjudications immobilières (édition de décembre 2026) : adresse de la page et des
 * fichiers à télécharger, lus par la page, le sitemap, le pied de page et `/llms.txt`.
 *
 * Les chiffres de la page viennent de l'étude publiée (le PDF ci-dessous), calculée hors du site à partir de
 * DVF (DGFiP, Etalab) et de DVF+ open data (Cerema) : ils ne sont pas recalculés ici. Une nouvelle édition
 * change ensemble le PDF, le lot de données, `OBSERVATORY_EDITION`, `OBSERVATORY_PRICE_GAP`, les
 * tableaux de la page et les séries par département (`observatory-departments.ts`).
 */
export const OBSERVATORY_PATH = "/observatoire-encheres-immobilieres";
export const OBSERVATORY_TITLE = "Observatoire des adjudications immobilières";
export const OBSERVATORY_EDITION = "décembre 2026";
/** Mise en ligne de l'étude ; ne bouge plus, à la différence de `OBSERVATORY_LAST_UPDATED`. */
const OBSERVATORY_PUBLISHED = "2026-12-04";
export const OBSERVATORY_LAST_UPDATED = "2026-12-29";
export const OBSERVATORY_PDF_PATH = "/observatoire/observatoire-encheres-immobilieres-2026.pdf";
export const OBSERVATORY_DATA_PATH = "/observatoire/observatoire-donnees-et-scripts-2026.zip";

/**
 * Prix au m² d'un logement adjugé rapporté au prix médian au m² des ventes ordinaires de logements de la
 * commune, par année (étude, section 9.4) : adjudications comparées, puis 1er quartile, médiane et 3e
 * quartile du rapport, en %. Recopiés de l'étude une seule fois, ici : la page de l'observatoire les met
 * en forme dans son tableau, l'accueil en tire sa bande par année. 2024 est provisoire.
 */
export const OBSERVATORY_PRICE_GAP: ReadonlyArray<{
  year: number;
  compared: number;
  q1: number;
  median: number;
  q3: number;
}> = [
  { year: 2014, compared: 2781, q1: 44, median: 60, q3: 79 },
  { year: 2015, compared: 2949, q1: 44, median: 60, q3: 77 },
  { year: 2016, compared: 3300, q1: 43, median: 60, q3: 77 },
  { year: 2017, compared: 3313, q1: 42, median: 59, q3: 77 },
  { year: 2018, compared: 3171, q1: 44, median: 61, q3: 79 },
  { year: 2019, compared: 3130, q1: 45, median: 62, q3: 80 },
  { year: 2020, compared: 2080, q1: 44, median: 62, q3: 81 },
  { year: 2021, compared: 2725, q1: 47, median: 64, q3: 83 },
  { year: 2022, compared: 2346, q1: 44, median: 62, q3: 81 },
  { year: 2023, compared: 2082, q1: 44, median: 60, q3: 78 },
  { year: 2024, compared: 1817, q1: 45, median: 62, q3: 78 },
];

/**
 * Données structurées `Dataset` du lot à télécharger. Aucun chiffre : certains prix médians diffèrent
 * entre la page et le fichier CSV. Pas de champ `license` : aucune licence n'est choisie pour ce lot.
 */
export function observatoryDatasetStructuredData(origin: string): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "Dataset",
    "@id": `${origin}${OBSERVATORY_PATH}#donnees`,
    name: OBSERVATORY_TITLE,
    description:
      "Séries par année, par mois et par département des adjudications immobilières enregistrées en France, et rapport entre le prix au m² adjugé et celui des ventes de la même commune, calculés à partir de DVF et de DVF+ open data. Hors Alsace, Moselle et Mayotte ; 2024 provisoire.",
    url: `${origin}${OBSERVATORY_PATH}`,
    inLanguage: "fr-FR",
    isAccessibleForFree: true,
    datePublished: OBSERVATORY_PUBLISHED,
    dateModified: OBSERVATORY_LAST_UPDATED,
    temporalCoverage: "2014/2024",
    spatialCoverage: { "@type": "Place", name: "France" },
    creator: { "@type": "Organization", "@id": `${origin}/#organisation`, name: "Immojudis" },
    distribution: {
      "@type": "DataDownload",
      contentUrl: `${origin}${OBSERVATORY_DATA_PATH}`,
      encodingFormat: "application/zip",
    },
  };
}
