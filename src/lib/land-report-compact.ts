/**
 * Dossier du terrain allégé, tel qu'il est gardé par vente (`land-report-store.server.ts`). MODULE PUR.
 *
 * Les zones sont découpées autour des parcelles, seule partie que le plan (`LandParcelDiagram`) montre ; les contraintes, à
 * l'emprise des parcelles, assez pour calculer la part du terrain couverte. Les projets sont recalculés à la lecture.
 */
import { buildLandProjectAnalyses } from "@/lib/land-project-analysis";
import type { LandGeometry, LandReport } from "@/lib/land-report-types";

/** Poids maximal d'un dossier gardé, en octets ; la table accepte 1,5 Mo, espaces ajoutés par `jsonb` compris. */
const MAX_REPORT_BYTES = 1_200_000;
/** Sept décimales de degré : environ un centimètre. */
const COORDINATE_SCALE = 1e7;
/** Marge du plan autour des parcelles, en nombre de fois leur plus grande dimension : plus large que son cadre. */
const DRAWN_MARGIN = 2;

export type StoredLandReport = Omit<LandReport, "projects">;

/** Le dossier à garder ; `null` : trop lourd, même sans ce qui entoure les parcelles. */
export function compactLandReport(report: LandReport): StoredLandReport | null {
  const { projects: _projects, planning, ...rest } = report;
  const parcels = planning.parcels.map((parcel) => ({
    ...parcel,
    geometry: mapRings(parcel.geometry, (ring) => ring.map(roundPosition)),
  }));
  const outlines = parcels.map((parcel) => parcel.geometry);
  const ground = frameAround(outlines, 0);
  const withZonesIn = (frame: Edge[]): StoredLandReport => ({
    ...rest,
    planning: {
      ...planning,
      parcels,
      zones: planning.zones.map((zone) => clipped(zone, frame)),
      constraints: planning.constraints.map((constraint) => clipped(constraint, ground)),
    },
  });
  return (
    [frameAround(outlines, DRAWN_MARGIN), ground]
      .map(withZonesIn)
      .find((candidate) => jsonBytes(candidate) <= MAX_REPORT_BYTES) ?? null
  );
}

export function restoreLandReport(stored: StoredLandReport): LandReport {
  return { ...stored, projects: buildLandProjectAnalyses(stored) };
}

export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

/** Une limite : l'axe (0 : longitude, 1 : latitude), sa valeur, et le côté gardé. */
type Edge = { axis: 0 | 1; at: number; keepAbove: boolean };

/** Le rectangle des parcelles, élargi ; sans parcelle, aucune limite. */
function frameAround(geometries: LandGeometry[], marginRatio: number): Edge[] {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [longitude, latitude] of geometries.flatMap((geometry) =>
    polygonsOf(geometry).flat(2),
  )) {
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  }
  if (west > east) return [];
  // Un degré de longitude est plus court qu'un degré de latitude.
  const shrink = Math.cos((((south + north) / 2) * Math.PI) / 180);
  const margin = marginRatio * Math.max((east - west) * shrink, north - south);
  return [
    { axis: 0, at: west - margin / shrink, keepAbove: true },
    { axis: 0, at: east + margin / shrink, keepAbove: false },
    { axis: 1, at: south - margin, keepAbove: true },
    { axis: 1, at: north + margin, keepAbove: false },
  ];
}

/** Un contour entièrement hors du cadre reste, vide : il est connu et ne couvre rien. */
function clipped<T extends { geometry?: LandGeometry }>(item: T, frame: Edge[]): T {
  if (!item.geometry) return item;
  return {
    ...item,
    geometry: mapRings(item.geometry, (ring) => {
      // Sutherland-Hodgman, une limite après l'autre, sur l'anneau ouvert.
      const open = frame.reduce(clipRing, ring.slice(0, -1));
      return open.length < 3 ? [] : [...open, open[0]].map(roundPosition);
    }),
  };
}

function clipRing(ring: number[][], { axis, at, keepAbove }: Edge): number[][] {
  const inside = (point: number[]) => (keepAbove ? point[axis] >= at : point[axis] <= at);
  return ring.flatMap((point, index) => {
    const previous = ring.at(index - 1)!;
    const crossing =
      inside(point) === inside(previous)
        ? []
        : [
            previous.map(
              (value, coordinate) =>
                value +
                ((point[coordinate] - value) * (at - previous[axis])) /
                  (point[axis] - previous[axis]),
            ),
          ];
    return inside(point) ? [...crossing, point] : crossing;
  });
}

/** Transforme chaque anneau ; un anneau vide disparaît, et tout son polygone si c'est sa limite. */
function mapRings(
  geometry: LandGeometry,
  transform: (ring: number[][]) => number[][],
): LandGeometry {
  const polygons = polygonsOf(geometry).flatMap((polygon) => {
    const [outline, ...holes] = polygon.map(transform);
    return outline?.length ? [[outline, ...holes.filter((hole) => hole.length)]] : [];
  });
  return geometry.type === "Polygon" && polygons.length
    ? { type: "Polygon", coordinates: polygons[0] }
    : { type: "MultiPolygon", coordinates: polygons };
}

function polygonsOf({ type, coordinates }: LandGeometry): number[][][][] {
  return type === "Polygon" ? [coordinates as number[][][]] : (coordinates as number[][][][]);
}

function roundPosition([longitude, latitude]: number[]): number[] {
  return [longitude, latitude].map(
    (value) => Math.round(value * COORDINATE_SCALE) / COORDINATE_SCALE,
  );
}
