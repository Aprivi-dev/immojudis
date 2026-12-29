import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCsvRecords } from "@/lib/csv-records";

/**
 * Résultats de l'observatoire, tels que le programme de calcul les a écrits
 * (`src/content/observatoire/donnees/`). Seule lecture de ces fichiers dans le site : aucun chiffre n'est
 * recopié ailleurs. Lus sur le disque et jamais importés : le JSON complet (120 Ko) ne peut pas partir
 * au navigateur. Chaque chemin s'écrit en entier : c'est ainsi que Next trouve les fichiers à joindre aux pages
 * calculées en ligne.
 */
type Quartiles = readonly [q1: number, median: number, q3: number];
type Interval = readonly [low: number, high: number];

export type ObservatoryResults = {
  volumes_annee: Record<
    string,
    {
      adjudications: number;
      dvfplus: number;
      quartiles: Quartiles;
      ensemble: number;
      part_pct: number;
    }
  >;
  /** « Une vente immobilière sur … » est une adjudication, par année. */
  une_vente_sur: Record<string, number>;
  /** Logements revendus dans les deux ans, adjugés ou achetés autrement. */
  reventes: Record<"adjuge" | "ordinaire", { revendus_24_mois: { part: number } }>;
  evolutions: Record<"2014-2023" | "2014_15-2023_24", { pct: number; ic: Interval }>;
  /**
   * Moyennes annuelles 2014-2015 et 2023-2024, évolution en % et son intervalle à 95 %, ou la raison de leur
   * absence.
   */
  evolution_departement: Record<
    string,
    readonly [
      firstAverage: number,
      lastAverage: number,
      change: number | null,
      changeLow: number | null,
      changeHigh: number | null,
      missingReason: string | null,
    ]
  >;
  rapport_commune: Record<string, { comparees: number; quartiles: Quartiles; ic: Interval }>;
  rapport_commune_2014_2024: { n: number; quartiles: Quartiles; ic: Interval };
  regression_2014_2024: { n: number; effet_pct: number; ic: Interval };
  profil: Record<
    string,
    Record<
      `${"maison" | "appartement"}_${"adjuge" | "ordinaire"}`,
      { n: number; surface: Quartiles; prix: Quartiles; prix_m2: Quartiles }
    >
  >;
  rapport_voisins: Record<
    "500m" | "1km" | "2km",
    { n: number; quartiles: Quartiles; ic: Interval }
  > & {
    niveau_prix: ReadonlyArray<{
      de: number;
      a: number | null;
      n: number;
      quartiles: Quartiles;
      ic: Interval;
    }>;
  };
};

const DVF_PLUS = "DVF+ open data (Cerema), diffusion du 6 octobre 2026";
const DGFIP = "DVF (DGFiP), édition du 12 octobre 2026";
const GEOLOCATED =
  "DVF géolocalisées (Etalab), édition du 20 octobre 2026 (premier semestre 2021 : diffusion du 6 octobre 2026)";

/** Les bases d'où viennent les résultats, avec leur date : à changer avec les fichiers de résultats. */
export const OBSERVATORY_SOURCES = {
  volumes: `${DVF_PLUS}, et ${DGFIP}`,
  communePrices: DVF_PLUS,
  nearbyPrices: GEOLOCATED,
  allPrices: `${DVF_PLUS}, et ${GEOLOCATED}`,
} as const;

/** Première et dernière année des séries. 2025 est dans les fichiers, mais incomplète : jamais affichée. */
export const OBSERVATORY_YEARS = Array.from({ length: 11 }, (_, index) => 2014 + index);
/** Dernière année des séries : des actes lui manquent encore. */
export const PROVISIONAL_YEAR = 2024;

/** L'année telle qu'elle s'affiche : celle qui est provisoire le dit. */
export const yearLabel = (year: number) =>
  year === PROVISIONAL_YEAR ? `${year} (provisoire)` : String(year);

let results: ObservatoryResults | undefined;

export function observatoryResults(): ObservatoryResults {
  return (results ??= JSON.parse(
    readFileSync(join(process.cwd(), "src/content/observatoire/donnees/resultats.json"), "utf8"),
  ) as ObservatoryResults);
}

let departmentRows: ReadonlyMap<string, readonly number[]> | undefined;

/** Adjudications de chaque département, dans l'ordre de `OBSERVATORY_YEARS`. */
export function departmentVolumes(): ReadonlyMap<string, readonly number[]> {
  return (departmentRows ??= new Map(
    parseCsvRecords(
      readFileSync(
        join(process.cwd(), "src/content/observatoire/donnees/volumes_departement_annee.csv"),
        "utf8",
      ),
    ).map((row) => [row.departement, OBSERVATORY_YEARS.map((year) => Number(row[year]))]),
  ));
}

export type SecondCalculation = {
  /** Déjà en % pour une part, contrairement à `resultats.json`. */
  valeur: number;
  ic95_bas: number | null;
  ic95_haut: number | null;
  periode: string;
  nombre_de_cas: number;
};

let secondRows: Readonly<Record<string, SecondCalculation>> | undefined;

/** Résultats du second calcul, qui contrôle le premier, par nom de chiffre. */
export function secondCalculation(): Readonly<Record<string, SecondCalculation>> {
  const number = (cell: string) => (cell === "" ? null : Number(cell));
  return (secondRows ??= Object.fromEntries(
    parseCsvRecords(
      readFileSync(
        join(process.cwd(), "src/content/observatoire/donnees/second_calcul.csv"),
        "utf8",
      ),
    ).map((row) => [
      row.chiffre,
      {
        valeur: Number(row.valeur),
        ic95_bas: number(row.ic95_bas),
        ic95_haut: number(row.ic95_haut),
        periode: row.periode,
        nombre_de_cas: Number(row.nombre_de_cas),
      },
    ]),
  ));
}

let confirmedDeclines: ReadonlySet<string> | undefined;

/**
 * Codes des départements dont la baisse est confirmée : l'intervalle à 95 % exclut zéro dans les deux calculs,
 * et la baisse tient avec d'autres années de comparaison.
 */
export function confirmedDeclineCodes(): ReadonlySet<string> {
  return (confirmedDeclines ??= new Set(
    parseCsvRecords(
      readFileSync(
        join(process.cwd(), "src/content/observatoire/donnees/second_calcul_departements.csv"),
        "utf8",
      ),
    ).flatMap((row) => (row.baisse_confirmee === "oui" ? [row.departement] : [])),
  ));
}
