import type { LandCoordinates, LandGeometry } from "../land-report-types";
import { polygonsOf, ringCrossings } from "./interior-point";

/** Bandes horizontales par parcelle : la part est juste à environ un demi-point près. */
const STRIPS = 200;

type Interval = [start: number, end: number];

/** Ce que les polygones couvrent à cette latitude, d'ouest en est, trous compris. */
function intervalsAt(polygons: number[][][][], latitude: number): Interval[] {
  return polygons.flatMap((rings) => {
    const crossings = rings
      .flatMap((ring) => ringCrossings(ring, latitude))
      .sort((left, right) => left - right);
    return crossings.flatMap((end, index): Interval[] =>
      index % 2 ? [[crossings[index - 1]!, end]] : [],
    );
  });
}

/** Réunit les intervalles qui se recouvrent : deux zones superposées ne comptent qu'une fois. */
function merged(intervals: Interval[]): Interval[] {
  const result: Interval[] = [];
  for (const [start, end] of intervals.sort((left, right) => left[0] - right[0])) {
    const last = result.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else result.push([start, end]);
  }
  return result;
}

/** Les seuls côtés qui traversent ces latitudes : une zone peut en compter des dizaines de milliers. */
function sidesWithin(geometry: LandGeometry, south: number, north: number): number[][][][] {
  return polygonsOf(geometry).map((rings) =>
    rings.flatMap((ring) =>
      ring.slice(1).flatMap((end, index) => {
        const start = ring[index]!;
        const outside =
          Math.max(start[1]!, end[1]!) < south || Math.min(start[1]!, end[1]!) > north;
        return outside ? [] : [[start, end]];
      }),
    ),
  );
}

/**
 * La part du terrain (de 0 à 1) que ces contours couvrent ensemble ; `null` si le terrain n'a pas de
 * surface. Une zone voisine qui touche seulement la limite rend 0 ou presque.
 */
export function coveredShare(ground: LandGeometry[], covers: LandGeometry[]): number | null {
  let total = 0;
  let covered = 0;
  for (const parcel of ground.map(polygonsOf)) {
    const latitudes = parcel.flat(2).map((position) => position[1]!);
    const south = Math.min(...latitudes);
    const north = Math.max(...latitudes);
    const sides = covers.flatMap((cover) => sidesWithin(cover, south, north));
    const height = (north - south) / STRIPS;
    for (let strip = 0; strip < STRIPS; strip += 1) {
      const latitude = south + (strip + 0.5) * height;
      const inside = intervalsAt(parcel, latitude);
      const over = merged(intervalsAt(sides, latitude));
      for (const [start, end] of inside) {
        total += (end - start) * height;
        for (const [from, to] of over) {
          covered += Math.max(0, Math.min(end, to) - Math.max(start, from)) * height;
        }
      }
    }
  }
  return total > 0 ? covered / total : null;
}

export function containsPoint(geometry: LandGeometry, point: LandCoordinates): boolean {
  return intervalsAt(polygonsOf(geometry), point.latitude).some(
    ([start, end]) => start <= point.longitude && point.longitude <= end,
  );
}
