/**
 * Ce que la BD TOPO de l'IGN dit des bâtiments posés sur des parcelles. MODULE PUR ; lecture : `buildings-source.ts`.
 *
 * L'année, les niveaux, les logements, les murs et le toit viennent du fisc : l'IGN les rapproche de chaque bâtiment et note
 * ce rapprochement (`appariement_fichiers_fonciers`). L'emprise et la hauteur sont mesurées.
 */
import { coveredShare } from "@/lib/land-planning/coverage";
import { geometryOf, propertiesOf, text, type GeoJsonFeature } from "@/lib/land-planning/helpers";
import { polygonsOf } from "@/lib/land-planning/interior-point";
import type {
  LandBuilding,
  LandBuildings,
  LandGeometry,
  LandParcel,
  LandReport,
} from "@/lib/land-report-types";

/** À changer avec le sens d'une valeur : les dossiers gardés relisent alors leurs bâtiments, sans être refaits. */
export const LAND_BUILDINGS_VERSION = "land-buildings-1";

/** Trois au plus : au-delà, rien ne dit lequel est vendu. */
export const MAX_DESCRIBED_BUILDINGS = 3;
/** Ressemblance entre le bâtiment et les locaux du fisc, de 0 à 1. */
const MIN_TAX_MATCH = 0.7;
const METRES_PER_DEGREE = 111_320;

// Codes de la notice de la BD TOPO 3.5. 0 (indéterminé) et 9 (autres) n'apprennent rien.
const WALLS: Record<string, string> = {
  1: "pierre",
  2: "meulière",
  3: "béton",
  4: "briques",
  5: "aggloméré",
  6: "bois",
};
const ROOFS: Record<string, string> = {
  1: "tuiles",
  2: "ardoises",
  3: "zinc ou aluminium",
  4: "béton",
};

/** La lecture, si elle vaut encore pour les parcelles de ce dossier. */
export function currentBuildings(
  buildings: LandBuildings | undefined,
  { parcels }: Pick<LandReport["planning"], "parcels">,
): LandBuildings | undefined {
  return buildings?.version === LAND_BUILDINGS_VERSION &&
    buildings.parcelIds.join() === parcelIds(parcels).join()
    ? buildings
    : undefined;
}

function parcelIds(parcels: Pick<LandParcel, "id">[]): string[] {
  return parcels.map(({ id }) => id).sort();
}

export function buildingsOnParcels(
  features: GeoJsonFeature[],
  parcels: LandParcel[],
  now: Date,
): LandBuildings {
  const ground = parcels.map(({ geometry }) => geometry);
  const buildings = features.flatMap((feature) => {
    const properties = propertiesOf(feature);
    const geometry = geometryOf(feature);
    return geometry && isCounted(properties) && isOn(ground, geometry)
      ? [describeBuilding(properties, geometry, now)]
      : [];
  });
  return {
    version: LAND_BUILDINGS_VERSION,
    readAt: now.toISOString(),
    parcelIds: parcelIds(parcels),
    total: buildings.length,
    items: buildings
      .sort((left, right) => right.footprintM2 - left.footprintM2)
      .slice(0, MAX_DESCRIBED_BUILDINGS),
  };
}

type Properties = ReturnType<typeof propertiesOf>;

function isCounted(properties: Properties): boolean {
  return (
    properties.construction_legere !== true &&
    properties.usage_1 !== "Annexe" &&
    properties.etat_de_l_objet === "En service"
  );
}

/** Plus de la moitié de l'emprise : deux tracés décalés d'un demi-mètre ne font pas entrer la maison du voisin. */
function isOn(ground: LandGeometry[], building: LandGeometry): boolean {
  return (coveredShare([building], ground) ?? 0) > 0.5;
}

function describeBuilding(properties: Properties, geometry: LandGeometry, now: Date): LandBuilding {
  const match = text(properties.appariement_fichiers_fonciers);
  const isReliable = isReliableMatch(match);
  const tax = isReliable ? properties : {};
  const yearBuilt = yearOf(tax.date_d_apparition, now);
  return {
    // Rapproché sans certitude, l'usage peut être celui du voisin ; sans rapprochement, c'est celui de l'IGN.
    usage: match && !isReliable ? null : text(properties.usage_1),
    footprintM2: Math.round(areaM2(geometry)),
    heightM: positive(properties.hauteur),
    levels: positive(tax.nombre_d_etages),
    dwellings: tax.nombre_de_logements === 0 ? 0 : positive(tax.nombre_de_logements),
    yearBuilt,
    yearIsRounded: yearBuilt !== null && yearBuilt < 1949 && yearBuilt % 10 === 0,
    walls: materialsOf(tax.materiaux_des_murs, WALLS),
    roof: materialsOf(tax.materiaux_de_la_toiture, ROOFS),
  };
}

/** « A 1.0 » : un seul bâtiment sur la parcelle, surfaces concordantes ; « B » : deux ou trois ; « C » : hasardeux. */
function isReliableMatch(match: string | null): boolean {
  const score = /^[AB] (\d(?:\.\d+)?)$/.exec(match ?? "")?.[1];
  return score !== undefined && Number(score) >= MIN_TAX_MATCH;
}

function yearOf(value: unknown, now: Date): number | null {
  const year = Number(/^(\d{4})-/.exec(text(value) ?? "")?.[1]);
  return year >= 1000 && year <= now.getFullYear() ? year : null;
}

function positive(value: unknown): number | null {
  return typeof value === "number" && value > 0 ? value : null;
}

/** Deux chiffres, un par matériau ; « 11 » n'en dit qu'un. « TL » : tôle (Mayotte). */
function materialsOf(value: unknown, names: Record<string, string>): string[] {
  const code = text(value) ?? "";
  if (code === "TL") return ["tôle"];
  return [...new Set([...code].flatMap((digit) => names[digit] ?? []))];
}

function areaM2(geometry: LandGeometry): number {
  return polygonsOf(geometry).reduce((total, [outline, ...holes]) => {
    const inside = ringAreaM2(outline!);
    return total + holes.reduce((area, hole) => area - ringAreaM2(hole), inside);
  }, 0);
}

function ringAreaM2(ring: number[][]): number {
  const [west, south] = ring[0] as [number, number];
  const metresEast = METRES_PER_DEGREE * Math.cos((south * Math.PI) / 180);
  const points = ring.map(([longitude, latitude]): [number, number] => [
    (longitude! - west) * metresEast,
    (latitude! - south) * METRES_PER_DEGREE,
  ]);
  const doubled = points.slice(1).reduce((sum, [x, y], index) => {
    const [previousX, previousY] = points[index]!;
    return sum + previousX * y - x * previousY;
  }, 0);
  return Math.abs(doubled) / 2;
}
