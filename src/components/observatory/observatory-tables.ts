import type { ObservatoryTable } from "@/components/observatory/observatory-charts";
import { DEPARTMENTS } from "@/lib/department-pages";
import { formatNumber, formatPercent, formatPrice, formatSurface } from "@/lib/format";
import {
  departmentVolumes,
  OBSERVATORY_SOURCES,
  OBSERVATORY_YEARS,
  observatoryResults,
  PROVISIONAL_YEAR,
  secondCalculation,
} from "@/lib/observatory-results.server";

/** Tableaux que le texte de l'étude appelle par `[[tableau:identifiant]]`, tirés des résultats. */
export type StudyTable = ObservatoryTable & {
  caption: string;
  source: string;
  /** Long tableau : replié à l'écran, entier dans le PDF. */
  folded?: boolean;
};

const share = (value: number, digits = 0) => formatPercent(value * 100, digits, digits);
const interval = ([low, high]: readonly [number, number]) => `${share(low, 1)} à ${share(high, 1)}`;

function volumes(): StudyTable {
  const { volumes_annee } = observatoryResults();
  return {
    caption: "Adjudications enregistrées, prix médian et part dans l’ensemble des ventes",
    source: `${OBSERVATORY_SOURCES.volumes}. Prix en euros courants, tous biens confondus. Part : DVF+ seul.`,
    headers: ["Année", "Adjudications", "Prix médian", "Part des ventes"],
    rows: OBSERVATORY_YEARS.map((year) => {
      const { adjudications, quartiles, part_pct } = volumes_annee[year];
      return [
        year === PROVISIONAL_YEAR ? `${year} (provisoire)` : String(year),
        formatNumber(adjudications),
        formatPrice(quartiles[1]),
        formatPercent(part_pct, 2, 2),
      ];
    }),
  };
}

function methods(): StudyTable {
  const { rapport_commune_2014_2024, rapport_voisins, regression_2014_2024 } = observatoryResults();
  const second = secondCalculation()["prix adjugé par régression"];
  const ratio = (effect: number) => 1 + effect / 100;
  const neighbours = (radius: "500m" | "1km" | "2km", name: string) => {
    const { n, quartiles, ic } = rapport_voisins[radius];
    return [name, "2021-2024", formatNumber(n), share(quartiles[1], 1), interval(ic)];
  };
  return {
    caption: "Le prix adjugé rapporté au prix local, selon la méthode",
    source: `${OBSERVATORY_SOURCES.allPrices}. Hors frais. 2024 est provisoire et 2025 incomplète. Cas : logements adjugés comparés ; pour la régression du premier calcul, toutes les ventes.`,
    headers: ["Prix local de référence", "Période", "Cas", "Rapport", "Intervalle à 95 %"],
    rows: [
      neighbours("500m", "Ventes à moins de 500\u00a0m"),
      neighbours("1km", "Ventes à moins de 1\u00a0km"),
      neighbours("2km", "Ventes à moins de 2\u00a0km"),
      [
        "Médiane de la commune",
        "2014-2024",
        formatNumber(rapport_commune_2014_2024.n),
        share(rapport_commune_2014_2024.quartiles[1], 1),
        interval(rapport_commune_2014_2024.ic),
      ],
      [
        "Régression, premier calcul",
        "2014-2024",
        formatNumber(regression_2014_2024.n),
        share(ratio(regression_2014_2024.effet_pct), 1),
        interval([ratio(regression_2014_2024.ic[0]), ratio(regression_2014_2024.ic[1])]),
      ],
      [
        "Régression, second calcul",
        second.periode,
        formatNumber(second.nombre_de_cas),
        formatPercent(second.valeur, 1, 1),
        `${formatPercent(second.ic95_bas, 1, 1)} à ${formatPercent(second.ic95_haut, 1, 1)}`,
      ],
    ],
  };
}

function profile(): StudyTable {
  const year = 2023;
  const homes = observatoryResults().profil[year];
  const row = (name: string, key: keyof typeof homes) => {
    const { n, surface, prix, prix_m2 } = homes[key];
    return [
      name,
      formatNumber(n),
      formatSurface(surface[1]),
      formatPrice(prix[1]),
      formatPrice(prix_m2[1]),
    ];
  };
  return {
    caption: `Surface et prix médians des logements, adjugés ou vendus autrement, en ${year}`,
    source: `${OBSERVATORY_SOURCES.communePrices}, ventes d’un seul logement. Hors frais.`,
    headers: ["Logement", "Ventes", "Surface", "Prix", "Prix au m²"],
    rows: [
      row("Maison adjugée", "maison_adjuge"),
      row("Maison, vente ordinaire", "maison_ordinaire"),
      row("Appartement adjugé", "appartement_adjuge"),
      row("Appartement, vente ordinaire", "appartement_ordinaire"),
    ],
  };
}

function departments(): StudyTable {
  const volumes = departmentVolumes();
  return {
    caption:
      "Adjudications enregistrées par an dans chaque département, 2014-2024 (2024 provisoire)",
    source: `${OBSERVATORY_SOURCES.volumes}. Bas-Rhin, Haut-Rhin, Moselle et Mayotte : non couverts.`,
    folded: true,
    headers: ["Département", ...OBSERVATORY_YEARS.map(String)],
    rows: DEPARTMENTS.flatMap(({ code, name }) => {
      const counts = volumes.get(code);
      return counts ? [[`${name} (${code})`, ...counts.map((count) => formatNumber(count))]] : [];
    }),
  };
}

export function observatoryTable(id: string): StudyTable {
  switch (id) {
    case "volumes-annee":
      return volumes();
    case "volumes-departement":
      return departments();
    case "methodes":
      return methods();
    case "profil":
      return profile();
    default:
      throw new Error(`etude.md : tableau inconnu « ${id} »`);
  }
}
