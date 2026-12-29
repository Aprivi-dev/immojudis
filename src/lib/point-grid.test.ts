import { describe, expect, it } from "vitest";
import { pointGridSize, pointLegend, pointRunPath, pointValueFor } from "./point-grid";

const grid = { rows: 2, size: 4, gap: 2 };

describe("pointValueFor", () => {
  it("prend la plus petite valeur ronde qui fait tenir le montant le plus haut", () => {
    expect(pointValueFor(300_000, 300)).toBe(1_000);
    expect(pointValueFor(300_001, 300)).toBe(2_000);
    expect(pointValueFor(1_500_000, 300)).toBe(5_000);
    expect(pointValueFor(0, 300)).toBe(1_000);
  });
});

describe("pointRunPath", () => {
  it("range les points en colonnes, un trait par ligne", () => {
    // 0 2 4
    // 1 3
    expect(pointRunPath(0, 5, grid)).toBe("M0 2H16M0 8H10");
    expect(pointGridSize(5, grid)).toEqual({ width: 16, height: 10 });
  });

  it("commence où la bande précédente s'arrête", () => {
    expect(pointRunPath(3, 5, grid)).toBe("M12 2H16M6 8H10");
  });

  it("rétrécit le dernier point quand le montant n'est pas rond", () => {
    expect(pointRunPath(0, 1.5, grid)).toBe("M0 2H4M0 8H2");
  });

  it("ne trace rien pour zéro point", () => {
    expect(pointRunPath(0, 0, grid)).toBe("");
    expect(pointGridSize(0, grid).width).toBe(0);
  });
});

it("dit la valeur d'un point", () => {
  expect(pointLegend(1_000)).toMatch(/^Un point vaut 1\s000\s€$/);
});
