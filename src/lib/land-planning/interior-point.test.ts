import { describe, expect, it } from "vitest";
import { interiorPoint } from "./interior-point";

/** Pair-impair sur tous les contours : dans la parcelle, hors des trous. */
function inside(rings: number[][][], x: number, y: number): boolean {
  return (
    rings
      .flatMap((ring) => ring.slice(1).map((end, index) => [ring[index]!, end] as const))
      .filter(
        ([[x1, y1], [x2, y2]]) =>
          y1! > y !== y2! > y && x < x1! + ((y - y1!) / (y2! - y1!)) * (x2! - x1!),
      ).length %
      2 ===
    1
  );
}

const rectangle = (west: number, south: number, east: number, north: number) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];

describe("interiorPoint", () => {
  const thinL = [
    [
      [0, 0],
      [10, 0],
      [10, 1],
      [1, 1],
      [1, 10],
      [0, 10],
      [0, 0],
    ],
  ];
  const ring = [rectangle(0, 0, 10, 10), rectangle(1, 1, 9, 9)];

  it.each([
    ["en L", thinL],
    ["à trou", ring],
  ])("tombe dans une parcelle %s, dont le centre est dehors", (_, rings) => {
    expect(inside(rings, 5, 5)).toBe(false);
    const point = interiorPoint({ type: "Polygon", coordinates: rings })!;
    expect(inside(rings, point.longitude, point.latitude)).toBe(true);
  });

  it("choisit la plus grande partie d'une parcelle en plusieurs morceaux", () => {
    const point = interiorPoint({
      type: "MultiPolygon",
      coordinates: [[rectangle(0, 0, 1, 1)], [rectangle(20, 20, 30, 30)]],
    });
    expect(point).toEqual({ longitude: 25, latitude: 25 });
  });

  it("ne rend rien pour un contour vide", () => {
    expect(interiorPoint({ type: "Polygon", coordinates: [] })).toBeNull();
  });
});
