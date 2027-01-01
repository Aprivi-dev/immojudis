import { LAND_REPORT_VERSION } from "@/lib/land-report";
import type {
  LandGeometry,
  LandParcel,
  LandReport,
  LandSourceCheck,
} from "@/lib/land-report-types";

/** Fixtures de test partagées : un petit terrain carré, une zone qui le déborde, un périmètre voisin. */
export function rectangle(
  west: number,
  south: number,
  east: number,
  north: number,
): LandGeometry & { type: "Polygon" } {
  return {
    type: "Polygon",
    coordinates: [
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
      ],
    ],
  };
}

export function landCheck(key: string, extra: Partial<LandSourceCheck> = {}): LandSourceCheck {
  return {
    key,
    label: key,
    status: "available",
    scope: "parcel",
    sourceUrl: `https://example.test/${key}`,
    checkedAt: "2027-01-01T00:00:00.000Z",
    ...extra,
  };
}

export const PARCEL = {
  id: "02691000AB0012",
  section: "AB",
  number: "0012",
  match: "listing_reference",
  surfaceM2: 640,
  geometry: rectangle(3, 49, 3.001, 49.001),
} as LandParcel;

export function landReport({
  generatedAt = "2027-01-01T00:00:00.000Z",
  planning,
  risks,
  rules,
}: {
  generatedAt?: string;
  planning?: Partial<LandReport["planning"]>;
  risks?: Partial<LandReport["risks"]>;
  rules?: Partial<LandReport["rules"]>;
} = {}): LandReport {
  return {
    version: LAND_REPORT_VERSION,
    generatedAt,
    planning: {
      locationStatus: "references_matched",
      coordinates: { longitude: 3.0005, latitude: 49.0005 },
      codeInsee: "02691",
      references: { cited: 1, found: 1 },
      parcels: [PARCEL],
      zones: [],
      documents: [],
      constraints: [],
      checks: [landCheck("cadastre.parcels")],
      warnings: [],
      completeCoverage: true,
      ...planning,
    },
    risks: { findings: [], checks: [landCheck("rga")], warnings: [], ...risks },
    rules: {
      rules: [],
      checks: [landCheck("rules")],
      warnings: [],
      completeCoverage: true,
      ...rules,
    },
    projects: [],
  };
}
