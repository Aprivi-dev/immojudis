import { describe, expect, it } from "vitest";
import type { LandGeometry } from "../land-report-types";
import { containsPoint, coveredShare } from "./coverage";

function rectangle(west: number, south: number, east: number, north: number): LandGeometry {
  return { type: "Polygon", coordinates: [ring(west, south, east, north)] };
}

function ring(west: number, south: number, east: number, north: number) {
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
}

const ground = rectangle(2, 48, 2.001, 48.001);

describe("coveredShare", () => {
  it.each<[string, LandGeometry[], number]>([
    ["une zone qui couvre tout", [rectangle(1, 47, 3, 49)], 1],
    ["une zone qui touche seulement la limite", [rectangle(2.001, 48, 2.002, 48.001)], 0],
    ["un quart du terrain", [rectangle(1, 47, 2.00025, 49)], 0.25],
    [
      "deux zones superposées, comptées une fois",
      [rectangle(1, 47, 2.0005, 49), rectangle(1, 47, 2.0005, 49)],
      0.5,
    ],
    [
      "une zone percée au-dessus du terrain",
      [{ type: "Polygon", coordinates: [ring(1, 47, 3, 49), ring(2, 48, 2.0005, 48.001)] }],
      0.5,
    ],
    [
      "une zone en deux morceaux",
      [
        {
          type: "MultiPolygon",
          coordinates: [[ring(1, 47, 2.0001, 49)], [ring(2.0009, 47, 3, 49)]],
        },
      ],
      0.2,
    ],
  ])("%s", (_, covers, share) => {
    expect(coveredShare([ground], covers)).toBeCloseTo(share, 2);
  });

  it("compte toutes les parcelles du lot, et ne conclut rien sans surface", () => {
    expect(coveredShare([ground, rectangle(2.001, 48, 2.002, 48.001)], [ground])).toBeCloseTo(
      0.5,
      2,
    );
    expect(coveredShare([], [ground])).toBeNull();
  });
});

it("containsPoint : dedans, dehors, dans un trou", () => {
  const pierced: LandGeometry = {
    type: "Polygon",
    coordinates: [ring(2, 48, 2.003, 48.003), ring(2.001, 48.001, 2.002, 48.002)],
  };
  expect(containsPoint(pierced, { longitude: 2.0005, latitude: 48.0015 })).toBe(true);
  expect(containsPoint(pierced, { longitude: 2.0015, latitude: 48.0015 })).toBe(false);
  expect(containsPoint(pierced, { longitude: 2.004, latitude: 48.0015 })).toBe(false);
});
