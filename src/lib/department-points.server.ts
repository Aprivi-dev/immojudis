import "server-only";
import pointData from "@/content/departements/points.json";
import { FRANCE_MAP_WIDTH, projectOnFranceMap, type LatLng } from "@/lib/department-geography";
import type { PublicTribunalActivity } from "@/lib/public-tribunal-activity";
import { normalizeFrenchSearchText } from "@/lib/search/french-geo-search";
import { tribunalPlaceName } from "@/lib/tribunal-pages";

/**
 * Contours de la France et des 101 départements en points carrés, et ville de chaque tribunal
 * judiciaire (`src/content/departements/points.json`, origine dans `LISEZ-MOI.md`). Un point du dessin est une
 * case d'une grille ; `points` est le tracé de ses rangées (`M colonne rangée h longueur`).
 */

export type PointShape = {
  columns: number;
  rows: number;
  points: string;
  /** Place d'un lieu dans la grille, en colonnes et rangées (décimales). */
  locate: (place: LatLng) => { column: number; row: number };
};

type DepartmentGrid = {
  west: number;
  north: number;
  pitch: number;
  columns: number;
  rows: number;
  points: string;
};

const DEPARTMENT_GRIDS: Readonly<Record<string, DepartmentGrid | undefined>> =
  pointData.departments;
const COURTS: Readonly<Record<string, number[] | undefined>> = pointData.courts;

/** Latitude dans la projection des grilles de département (Mercator), en degrés. */
const mercator = (latitude: number) =>
  (Math.log(Math.tan(Math.PI / 4 + (latitude * Math.PI) / 360)) * 180) / Math.PI;

export function departmentShape(code: string): PointShape | null {
  const grid = DEPARTMENT_GRIDS[code];
  if (!grid) return null;
  return {
    columns: grid.columns,
    rows: grid.rows,
    points: grid.points,
    locate: ([latitude, longitude]) => ({
      column: (longitude - grid.west) / grid.pitch,
      row: (grid.north - mercator(latitude)) / grid.pitch,
    }),
  };
}

/** La métropole et la Corse, dans le repère de la carte des départements (`projectOnFranceMap`). */
export const FRANCE_SHAPE: PointShape = {
  ...pointData.france,
  locate: ([latitude, longitude]) => {
    const { x, y } = projectOnFranceMap(latitude, longitude);
    const pitch = FRANCE_MAP_WIDTH / pointData.france.columns;
    return { column: x / pitch, row: y / pitch };
  },
};

/** Ville où siège un tribunal judiciaire, ou `null` si sa place n'est pas connue. */
export function tribunalPlace({
  department,
  city,
  name,
}: Pick<PublicTribunalActivity, "department" | "city" | "name">): LatLng | null {
  for (const town of [city, tribunalPlaceName(name)]) {
    const place = COURTS[`${department} ${normalizeFrenchSearchText(town)}`];
    if (place) return [place[0], place[1]];
  }
  return null;
}

function cells(points: string): { column: number; row: number }[] {
  return [...points.matchAll(/M(\d+) (\d+)h(\d+)/g)].flatMap(([, column, row, length]) =>
    Array.from({ length: Number(length) }, (_, index) => ({
      column: Number(column) + index,
      row: Number(row),
    })),
  );
}

/**
 * Tracé des points allumés : un par lieu, le point libre le plus proche. Deux ventes de la même commune
 * allument donc deux points voisins. Un lieu hors du dessin (outre-mer sur la carte de métropole) est
 * laissé de côté.
 */
export function litPoints(shape: PointShape, places: readonly LatLng[]): string {
  const free = cells(shape.points);
  let path = "";
  for (const place of places) {
    const { column, row } = shape.locate(place);
    if (column < -1 || row < -1 || column > shape.columns + 1 || row > shape.rows + 1) continue;
    let nearest = -1;
    let shortest = Infinity;
    for (let index = 0; index < free.length; index += 1) {
      const distance =
        (free[index].column + 0.5 - column) ** 2 + (free[index].row + 0.5 - row) ** 2;
      if (distance < shortest) {
        shortest = distance;
        nearest = index;
      }
    }
    if (nearest === -1) break;
    const [cell] = free.splice(nearest, 1);
    path += `M${cell.column} ${cell.row}h1`;
  }
  return path;
}
