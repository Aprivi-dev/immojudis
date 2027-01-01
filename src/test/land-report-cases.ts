/** Dossiers de terrain fictifs, pour les tests du résumé « La parcelle » et de son bloc. */
import type { LandSummaryContext } from "@/lib/land-report-summary";
import type {
  LandConstraint,
  LandGeometry,
  LandParcel,
  LandReport,
  LandRiskFinding,
  LandSourceCheck,
  LandSourceStatus,
  LandZone,
} from "@/lib/land-report-types";

const READ_AT = "2026-12-30T10:00:00.000Z";

export function rectangle(west: number, south: number, east: number, north: number): LandGeometry {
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

/** Parcelles côte à côte d'ouest en est : la première (AB 12) contient `INSIDE`. */
export function parcel(index = 0, overrides: Partial<LandParcel> = {}): LandParcel {
  const west = 2 + index * 0.001;
  return {
    id: `99999000AB00${12 + index}`,
    codeInsee: "99999",
    section: "AB",
    number: `00${12 + index}`,
    prefix: "000",
    surfaceM2: 640,
    geometry: rectangle(west, 48, west + 0.001, 48.001),
    match: "listing_reference",
    sourceUrl: "https://apicarto.ign.fr/api/cadastre/parcelle",
    ...overrides,
  };
}

export const INSIDE = "2.0005,48.0005";
/** Un point d'adresse sur la voie, hors de toute parcelle. */
export const OUTSIDE = "2.0005,48.0015";

export function zone(label: string, type: string, overrides: Partial<LandZone> = {}): LandZone {
  return {
    id: label,
    label,
    type,
    description: "",
    documentId: "",
    documentName: "PLU",
    parcelIds: [parcel().id],
    ...overrides,
  };
}

export function constraint(
  kind: LandConstraint["kind"],
  typeCode: string,
  overrides: Partial<LandConstraint> = {},
): LandConstraint {
  return {
    id: `${kind}-${typeCode}`,
    kind,
    label: "Périmètre",
    typeCode,
    layer: kind === "servitude" ? "assiette-sup-s" : `${kind}-surf`,
    parcelIds: [parcel().id],
    documentId: null,
    ...overrides,
  };
}

export function finding(
  id: string,
  overrides: Partial<LandRiskFinding> = {},
  point = INSIDE,
): LandRiskFinding {
  return {
    id,
    category: "other",
    label: id,
    scope: "point",
    status: "mapped",
    description: "",
    consequences: [],
    regulatory: null,
    sourceUrl: `https://www.georisques.gouv.fr/api?latlon=${point}`,
    sourceLabel: "Géorisques",
    checkedAt: READ_AT,
    ...overrides,
  };
}

export const flood = (level = "aléa de forte probabilité", point?: string) =>
  finding("tri-1", { category: "flood", level }, point);
export const clay = (level = "Exposition forte", point?: string) =>
  finding("rga-1", { category: "clay", level }, point);

const PLANNING_SOURCES = [
  "cadastre.parcels",
  "gpu.zone-urba",
  "gpu.prescription-surf",
  "gpu.prescription-lin",
  "gpu.prescription-pct",
  "gpu.assiette-sup-s",
  "gpu.assiette-sup-l",
  "gpu.assiette-sup-p",
];
const RISK_SOURCES = ["tri", "rga", "old"];

/** Un dossier où toutes les cartes ont répondu ; `statuses` change l'état d'une source. */
export function landReport({
  parcels = [parcel()],
  cited = parcels.filter((item) => item.match !== "address_point").length,
  notFound = [],
  zones = [zone("UCa2", "U")],
  constraints = [],
  findings = [],
  statuses = {},
  point = INSIDE,
}: {
  parcels?: LandParcel[];
  cited?: number;
  notFound?: LandReport["planning"]["references"]["notFound"];
  zones?: LandZone[];
  constraints?: LandConstraint[];
  findings?: LandRiskFinding[];
  statuses?: Record<string, LandSourceStatus>;
  /** Le point où les cartes de risques ont été lues. */
  point?: string;
} = {}): LandReport {
  const check = (key: string, scope: LandSourceCheck["scope"]): LandSourceCheck => ({
    key,
    label: key,
    scope,
    status:
      statuses[key] ??
      (findings.some(({ id }) => id.startsWith(`${key}-`)) ? "available" : "empty"),
    sourceUrl: `https://www.georisques.gouv.fr/api?latlon=${point}`,
    checkedAt: READ_AT,
  });
  const [longitude, latitude] = point.split(",").map(Number);
  return {
    version: "land-report-v1.1",
    generatedAt: READ_AT,
    planning: {
      locationStatus: parcels.length ? "references_matched" : "unresolved",
      coordinates: { longitude: longitude!, latitude: latitude! },
      codeInsee: "99999",
      references: {
        cited,
        found: parcels.filter((item) => item.match !== "address_point").length,
        notFound,
      },
      parcels,
      zones,
      documents: [],
      constraints,
      checks: PLANNING_SOURCES.map((key) => check(key, "parcel")),
      warnings: [],
      completeCoverage: true,
    },
    risks: { findings, checks: RISK_SOURCES.map((key) => check(key, "point")), warnings: [] },
    rules: { rules: [], checks: [], warnings: [], completeCoverage: false },
    projects: [],
  };
}

export function landContext(overrides: Partial<LandSummaryContext> = {}): LandSummaryContext {
  return {
    propertyFamily: "house",
    landSurfaceM2: null,
    listingZone: null,
    venue: "court",
    knownRiskTypes: [],
    closed: false,
    ...overrides,
  };
}
