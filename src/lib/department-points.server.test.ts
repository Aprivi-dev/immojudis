import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { FEES_SIMULATOR_DEPARTMENTS } from "@/components/fees-simulator/departments";
import {
  FRANCE_SHAPE,
  departmentShape,
  litPoints,
  tribunalPlace,
  type PointShape,
} from "./department-points.server";

/** Une grille de 3 colonnes sur 2 rangées, pleine, où un lieu se donne en [rangée, colonne]. */
const GRID: PointShape = {
  columns: 3,
  rows: 2,
  points: "M0 0h3M0 1h3",
  locate: ([row, column]) => ({ column, row }),
};

describe("departmentShape", () => {
  it("dessine tous les départements du site", () => {
    const missing = FEES_SIMULATOR_DEPARTMENTS.filter(({ code }) => !departmentShape(code));
    expect(missing).toEqual([]);
    expect(departmentShape("999")).toBeNull();
  });

  it("place Bordeaux dans le dessin de la Gironde, à l'ouest de Libourne", () => {
    const shape = departmentShape("33")!;
    const bordeaux = shape.locate([44.84, -0.58]);
    const libourne = shape.locate([44.92, -0.24]);
    expect(bordeaux.column).toBeGreaterThan(0);
    expect(bordeaux.column).toBeLessThan(libourne.column);
    expect(libourne.column).toBeLessThan(shape.columns);
    expect(libourne.row).toBeLessThan(bordeaux.row);
  });
});

describe("litPoints", () => {
  it("allume un point par vente : deux ventes de la même commune, deux points voisins", () => {
    expect(litPoints(GRID, [[0.5, 0.5]])).toBe("M0 0h1");
    const twice = litPoints(GRID, [
      [0.5, 0.5],
      [0.5, 0.5],
    ]);
    expect(twice).toMatch(/^M0 0h1M(1 0|0 1)h1$/);
  });

  it("laisse de côté un lieu hors du dessin et n'allume jamais plus de points qu'il n'y en a", () => {
    expect(litPoints(GRID, [[40, 40]])).toBe("");
    const crowded = litPoints(
      GRID,
      Array.from({ length: 20 }, () => [0.5, 1.5] as const),
    );
    expect(crowded.match(/M/g)).toHaveLength(6);
  });

  it("laisse l'outre-mer hors de la carte de métropole", () => {
    expect(litPoints(FRANCE_SHAPE, [[-20.88, 55.45]])).toBe("");
    expect(litPoints(FRANCE_SHAPE, [[48.86, 2.35]])).not.toBe("");
  });
});

describe("tribunalPlace", () => {
  it("trouve la ville du tribunal, par sa commune ou par son nom", () => {
    const place = tribunalPlace({ department: "33", city: "Bordeaux", name: "Bordeaux" });
    expect(place![0]).toBeCloseTo(44.8, 0);
    expect(tribunalPlace({ department: "33", city: null, name: "TJ Bordeaux" })).toEqual(place);
  });

  it("ne place pas un tribunal qu'elle ne connaît pas", () => {
    expect(tribunalPlace({ department: "33", city: "Nulle-Part", name: "Nulle-Part" })).toBeNull();
  });
});
