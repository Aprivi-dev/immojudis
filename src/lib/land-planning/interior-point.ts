import type { LandCoordinates, LandGeometry } from "../land-report-types";

/**
 * Un point garanti à l'intérieur du contour, trous compris : le centre de gravité d'une parcelle en L ou
 * percée peut tomber dehors. Entre deux sommets de latitudes voisines, aucun côté ne se croise : le milieu
 * d'un segment intérieur de cette bande est dans la parcelle. La plus grande bande est retenue, pour
 * rester loin des limites.
 */
export function interiorPoint(geometry: LandGeometry): LandCoordinates | null {
  let best: { area: number; point: LandCoordinates } | null = null;
  for (const rings of polygonsOf(geometry)) {
    const latitudes = [...new Set(rings.flat().map((position) => position[1]!))].sort(
      (left, right) => left - right,
    );
    for (let index = 1; index < latitudes.length; index += 1) {
      const height = latitudes[index]! - latitudes[index - 1]!;
      const latitude = latitudes[index - 1]! + height / 2;
      const crossings = rings
        .flatMap((ring) => ringCrossings(ring, latitude))
        .sort((left, right) => left - right);
      for (let edge = 1; edge < crossings.length; edge += 2) {
        const width = crossings[edge]! - crossings[edge - 1]!;
        const area = width * height;
        if (area > (best?.area ?? 0)) {
          best = { area, point: { longitude: crossings[edge - 1]! + width / 2, latitude } };
        }
      }
    }
  }
  return best?.point ?? null;
}

/** Les polygones d'un contour : pour chacun, sa limite puis ses trous. */
export function polygonsOf(geometry: LandGeometry): number[][][][] {
  return (
    geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates
  ) as number[][][][];
}

/** Longitudes où le contour traverse cette latitude. */
export function ringCrossings(ring: number[][], latitude: number): number[] {
  return ring.slice(1).flatMap((end, index) => {
    const [startLongitude, startLatitude] = ring[index]! as [number, number];
    const [endLongitude, endLatitude] = end as [number, number];
    if (startLatitude > latitude === endLatitude > latitude) return [];
    const ratio = (latitude - startLatitude) / (endLatitude - startLatitude);
    return [startLongitude + ratio * (endLongitude - startLongitude)];
  });
}
