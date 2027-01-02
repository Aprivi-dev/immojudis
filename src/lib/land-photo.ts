import { polygonsOf } from "@/lib/land-planning/interior-point";
import type { LandGeometry } from "@/lib/land-report-types";

/** Photos aériennes de l'IGN montrées dans « La parcelle », de la plus ancienne à la plus récente. */
export const LAND_PHOTO_PERIODS = ["1950", "2000", "recent"] as const;
export type LandPhotoPeriod = (typeof LAND_PHOTO_PERIODS)[number];

/** Taille de l'image servie, en pixels : le contour se dessine dans le même repère. */
export const LAND_PHOTO_SIZE = { width: 720, height: 540 };

const EARTH_RADIUS_M = 6_378_137;
/** Largeur montrée, en mètres au sol : assez pour situer un petit terrain, assez peu pour lire un grand. */
const MIN_WIDTH_M = 220;
const MAX_WIDTH_M = 1_200;
/** Part de la largeur occupée au plus par les parcelles. */
const PARCEL_SHARE = 0.6;

export type LandPhotoFrame = {
  /** Emprise en Web Mercator (EPSG:3857) : minX, minY, maxX, maxY. */
  bbox: [number, number, number, number];
  /** Longitude et latitude du milieu. */
  center: [number, number];
  /** Un point du cadastre (longitude, latitude) dans l'image, en pixels. */
  toImage: (position: readonly number[]) => [number, number];
};

/** Le cadre commun à toutes les photos et au contour ; `null` sans contour lisible ou s'il ne tient pas dans le cadre. */
export function landPhotoFrame(geometries: readonly LandGeometry[]): LandPhotoFrame | null {
  const points = geometries.flatMap((geometry) => polygonsOf(geometry).flat(2)).map(toMercator);
  if (!points.length || points.some((point) => !point.every(Number.isFinite))) return null;
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [minX, maxX, minY, maxY] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ];
  const ratio = LAND_PHOTO_SIZE.width / LAND_PHOTO_SIZE.height;
  const centerY = (minY + maxY) / 2;
  // En Web Mercator, un mètre au sol vaut 1 / cos(latitude).
  const metre = Math.cosh(centerY / EARTH_RADIUS_M);
  const needed = Math.max(maxX - minX, (maxY - minY) * ratio) / PARCEL_SHARE;
  if (needed > MAX_WIDTH_M * metre) return null;
  const width = Math.max(needed, MIN_WIDTH_M * metre);
  const left = (minX + maxX) / 2 - width / 2;
  const top = centerY + width / ratio / 2;
  return {
    bbox: [left, top - width / ratio, left + width, top],
    center: fromMercator([left + width / 2, centerY]),
    toImage: (position) => {
      const [x, y] = toMercator(position);
      const scale = LAND_PHOTO_SIZE.width / width;
      return [(x - left) * scale, (top - y) * scale];
    },
  };
}

/** Une photo et un contour se superposent-ils ? Le navigateur et le serveur n'arrondissent pas tous deux pareil. */
export function isSamePhotoFrame(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((edge, i) => Math.abs(edge - right[i]!) < 0.5);
}

function fromMercator([x, y]: readonly [number, number]): [number, number] {
  const degrees = 180 / Math.PI;
  return [(x / EARTH_RADIUS_M) * degrees, Math.atan(Math.sinh(y / EARTH_RADIUS_M)) * degrees];
}

function toMercator([longitude, latitude]: readonly number[]): [number, number] {
  const radians = Math.PI / 180;
  return [
    EARTH_RADIUS_M * longitude! * radians,
    EARTH_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (latitude! * radians) / 2)),
  ];
}
