import { formatPrice } from "@/lib/format";

/**
 * « Un point, une unité » (docs/design/fondations.md) : un montant se dessine en points carrés que
 * l'on peut compter, rangés en colonnes. Géométrie et échelle seules ; le dessin est `PointStrip`.
 */

/** Colonnes de `rows` points de `size` pixels, séparés de `gap` pixels. */
export type PointGrid = { rows: number; size: number; gap: number };

export function pointGridSize(count: number, { rows, size, gap }: PointGrid) {
  const length = (points: number) => Math.max(points * (size + gap) - gap, 0);
  return { width: length(Math.ceil(count / rows)), height: length(rows) };
}

/**
 * Tracé des points de rang `from` (compris) à `to` (exclu) : un trait par ligne de la grille, que le
 * pointillé `stroke-dasharray: size gap` coupe en points. `to` peut finir sur une fraction : le
 * dernier point est alors plus étroit d'autant.
 */
export function pointRunPath(from: number, to: number, { rows, size, gap }: PointGrid): string {
  const pitch = size + gap;
  const last = Math.ceil(to) - 1;
  let path = "";
  for (let row = 0; row < rows; row += 1) {
    const firstColumn = Math.ceil((from - row) / rows);
    const lastColumn = Math.floor((last - row) / rows);
    if (lastColumn < firstColumn) continue;
    const lastSize = lastColumn * rows + row === last ? size * (to - last) : size;
    path += `M${firstColumn * pitch} ${row * pitch + size / 2}H${lastColumn * pitch + lastSize}`;
  }
  return path;
}

const POINT_VALUES = [1_000, 2_000, 5_000, 10_000, 20_000, 50_000, 100_000];

/**
 * Valeur d'un point (en euros) pour que `highest` tienne dans `maxPoints`. Une seule valeur par figure
 * ou par liste, sinon deux dessins ne se comparent plus.
 */
export function pointValueFor(highest: number, maxPoints: number): number {
  return POINT_VALUES.find((value) => highest / value <= maxPoints) ?? POINT_VALUES.at(-1)!;
}

/** Légende d'une figure en points. */
export function pointLegend(value: number): string {
  return `Un point vaut ${formatPrice(value)}`;
}
