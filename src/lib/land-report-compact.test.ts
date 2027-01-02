import { describe, expect, it } from "vitest";
import { compactLandReport, jsonBytes, restoreLandReport } from "./land-report-compact";
import { landReport, PARCEL, rectangle } from "@/test/land-report-fixtures";
import type { LandConstraint, LandGeometry, LandZone } from "./land-report-types";

const zone = (geometry: LandGeometry | undefined, extra: Partial<LandZone> = {}): LandZone => ({
  id: "z",
  label: "UB",
  description: "",
  type: "U",
  documentId: "doc",
  documentName: "PLU",
  parcelIds: [PARCEL.id],
  geometry,
  ...extra,
});

const constraint = (geometry: LandGeometry | undefined): LandConstraint => ({
  id: "c",
  kind: "servitude",
  label: "AC1",
  typeCode: "ac1",
  layer: "servitude",
  parcelIds: [PARCEL.id],
  documentId: null,
  geometry,
});

function bounds(geometry: LandGeometry) {
  const positions = geometry.coordinates.flat(geometry.type === "Polygon" ? 1 : 2) as number[][];
  const [longitudes, latitudes] = [0, 1].map((axis) => positions.map((point) => point[axis]));
  return [
    Math.min(...longitudes),
    Math.min(...latitudes),
    Math.max(...longitudes),
    Math.max(...latitudes),
  ];
}

/** Un contour de `count` sommets, tous dans le rectangle de la parcelle. */
function heavyOutline(count: number): LandGeometry {
  const ring = Array.from({ length: count }, (_, index) => {
    const angle = (2 * Math.PI * index) / count;
    return [3.0005 + 0.0004 * Math.cos(angle), 49.0005 + 0.0004 * Math.sin(angle)];
  });
  return { type: "Polygon", coordinates: [[...ring, ring[0]]] };
}

describe("dossier du terrain allégé", () => {
  it("découpe une zone autour de la parcelle, avec assez de marge pour le plan", () => {
    const stored = compactLandReport(
      landReport({ planning: { zones: [zone(rectangle(2, 48, 4, 50))] } }),
    );
    const [west, south, east, north] = bounds(stored!.planning.zones[0].geometry!);
    expect(south).toBeCloseTo(48.998, 6);
    expect(north).toBeCloseTo(49.003, 6);
    expect(west).toBeLessThan(2.998);
    expect(west).toBeGreaterThan(2.99);
    expect(east).toBeGreaterThan(3.003);
    expect(east).toBeLessThan(3.01);
  });

  it("coupe une contrainte à l'emprise des parcelles sans changer la part couverte", () => {
    const stored = compactLandReport(
      landReport({ planning: { constraints: [constraint(rectangle(3.0005, 48, 4, 50))] } }),
    );
    expect(bounds(stored!.planning.constraints[0].geometry!)).toEqual([3.0005, 49, 3.001, 49.001]);
  });

  it("garde le trou d'une zone", () => {
    const holed: LandGeometry = {
      type: "Polygon",
      coordinates: [
        ...rectangle(2, 48, 4, 50).coordinates,
        ...rectangle(3.0002, 49.0002, 3.0004, 49.0004).coordinates,
      ] as number[][][],
    };
    const stored = compactLandReport(landReport({ planning: { zones: [zone(holed)] } }));
    expect(stored!.planning.zones[0].geometry!.coordinates).toHaveLength(2);
  });

  it("garde vide un contour qui ne touche pas la parcelle, et absent un contour inconnu", () => {
    const stored = compactLandReport(
      landReport({
        planning: { constraints: [constraint(rectangle(5, 50, 6, 51)), constraint(undefined)] },
      }),
    );
    expect(stored!.planning.constraints.map(({ geometry }) => geometry)).toEqual([
      { type: "MultiPolygon", coordinates: [] },
      undefined,
    ]);
  });

  it("arrondit les coordonnées au centimètre et ne modifie pas le dossier reçu", () => {
    const precise = { ...PARCEL, geometry: rectangle(3.000000012345, 49, 3.001, 49.001) };
    const report = landReport({ planning: { parcels: [precise] } });
    const before = structuredClone(report);
    const stored = compactLandReport(report);
    expect(bounds(stored!.planning.parcels[0].geometry)[0]).toBe(3);
    expect(report).toEqual(before);
  });

  it("retire les projets et les recalcule à la lecture", () => {
    const stored = compactLandReport(landReport())!;
    expect(stored).not.toHaveProperty("projects");
    expect(restoreLandReport(stored).projects.length).toBeGreaterThan(0);
  });

  it("ne coupe rien sans parcelle", () => {
    const whole = zone(rectangle(2, 48, 4, 50));
    const stored = compactLandReport(landReport({ planning: { parcels: [], zones: [whole] } }));
    expect(stored!.planning.zones).toEqual([whole]);
  });

  it("refuse un dossier trop lourd", () => {
    expect(
      compactLandReport(landReport({ planning: { zones: [zone(heavyOutline(80_000))] } })),
    ).toBeNull();
    expect(jsonBytes("é")).toBe(4);
  });
});
