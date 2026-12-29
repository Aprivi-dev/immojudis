/**
 * Observatoire des adjudications immobilières : adresses et choix d'édition, lus par la page, le plan
 * du site, la navigation et `/llms.txt`. Ce module va au navigateur (la navigation l'importe) : aucun
 * chiffre ici. Les résultats sont lus par `observatory-results.server.ts`, le texte de l'étude par
 * `observatory-study.server.ts`, dans `src/content/observatoire/`. Après un changement : `npm run observatoire:fichiers`.
 */
export const OBSERVATORY_PATH = "/observatoire-encheres-immobilieres";
export const OBSERVATORY_TITLE = "Observatoire des adjudications immobilières";

/** Choix de l'édition : chacun ne s'écrit qu'ici. Le PDF les imprime : le refaire après un changement. */
export const OBSERVATORY_EDITION = {
  label: "janvier 2027",
  /** Date de cette édition (données structurées, plan du site) : le jour de sa mise en ligne. */
  date: "2026-12-29",
  /** Qui signe l'étude, et qui l'édite. */
  author: { name: "Antoine Privileggio", role: "fondateur" },
  publisher: "Immojudis",
  pressEmail: "contact@immojudis.com",
  /** Licence des données, du programme et des graphiques. */
  licence: {
    name: "Licence Ouverte 2.0",
    url: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/",
  },
} as const;

/** Première mise en ligne de l'étude : ne bouge plus d'une édition à l'autre. */
const OBSERVATORY_FIRST_PUBLISHED = "2026-12-04";

const FILES = "/observatoire";
export const OBSERVATORY_PDF_PATH = `${FILES}/observatoire-adjudications-immobilieres-2027-01.pdf`;
export const OBSERVATORY_DATA_PATH = `${FILES}/observatoire-donnees-et-programme-2027-01.zip`;

export type ObservatoryChartFormat = "png" | "svg";

export function observatoryChartPath(id: string, format: ObservatoryChartFormat): string {
  return `${FILES}/graphiques/${id}.${format}`;
}

/**
 * Édition précédente, gardée à son adresse pour les liens existants : proposée seulement sous « Versions
 * et corrections », et hors des moteurs de recherche (en-tête posé par `src/proxy.ts`).
 */
export const OBSERVATORY_PREVIOUS_EDITION = {
  label: "décembre 2026",
  status: "remplacée",
  pdfPath: `${FILES}/observatoire-encheres-immobilieres-2026.pdf`,
  dataPath: `${FILES}/observatoire-donnees-et-scripts-2026.zip`,
} as const;

export function isReplacedObservatoryFile(pathname: string): boolean {
  const { pdfPath, dataPath } = OBSERVATORY_PREVIOUS_EDITION;
  return pathname === pdfPath || pathname === dataPath;
}

/** Données structurées `Dataset` du lot à télécharger. */
export function observatoryDatasetStructuredData(origin: string): Record<string, unknown> {
  const page = `${origin}${OBSERVATORY_PATH}`;
  const organisation = {
    "@type": "Organization",
    "@id": `${origin}/#organisation`,
    name: OBSERVATORY_EDITION.publisher,
  };
  return {
    "@context": "https://schema.org",
    "@type": "Dataset",
    "@id": `${page}#donnees`,
    name: OBSERVATORY_TITLE,
    description:
      "Nombre d’adjudications immobilières enregistrées en France par année, par mois, par région et par département, et rapport entre leur prix au m² et celui des ventes ordinaires de la même commune, calculés à partir des bases publiques DVF et DVF+ open data. Hors Alsace, Moselle et Mayotte ; 2024 provisoire.",
    url: page,
    inLanguage: "fr-FR",
    isAccessibleForFree: true,
    version: OBSERVATORY_EDITION.label,
    license: OBSERVATORY_EDITION.licence.url,
    datePublished: OBSERVATORY_FIRST_PUBLISHED,
    dateModified: OBSERVATORY_EDITION.date,
    temporalCoverage: "2014/2024",
    spatialCoverage: { "@type": "Place", name: "France" },
    variableMeasured: [
      "Nombre d’adjudications immobilières",
      "Prix médian adjugé",
      "Prix au m² adjugé rapporté au prix médian au m² de la commune",
    ],
    keywords: ["adjudication", "ventes aux enchères immobilières", "DVF", "prix immobiliers"],
    isBasedOn: [
      "https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres/",
      "https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres-geolocalisees/",
      "https://public.opendatasoft.com/explore/dataset/buildingref-france-demande-de-valeurs-foncieres-par-mutation-millesime/",
    ],
    creator: {
      "@type": "Person",
      name: OBSERVATORY_EDITION.author.name,
      jobTitle: OBSERVATORY_EDITION.author.role,
      affiliation: organisation,
    },
    publisher: organisation,
    distribution: [
      {
        "@type": "DataDownload",
        contentUrl: `${origin}${OBSERVATORY_DATA_PATH}`,
        encodingFormat: "application/zip",
      },
      {
        "@type": "DataDownload",
        contentUrl: `${origin}${OBSERVATORY_PDF_PATH}`,
        encodingFormat: "application/pdf",
      },
    ],
  };
}
