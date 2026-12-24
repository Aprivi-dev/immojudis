import { describe, expect, it } from "vitest";
import { clusterSalesLabel, framingPoints } from "./map-framing";

describe("cadrage de la carte", () => {
  it("ne cadre que sur les points plausibles", () => {
    const points = [
      { id: "paris", latitude: 48.85, longitude: 2.35 },
      { id: "alger", latitude: 36.75, longitude: 3.06 },
      { id: "inverse", latitude: 2.35, longitude: 48.85 },
    ];
    expect(framingPoints(points).map((point) => point.id)).toEqual(["paris"]);
  });

  describe("outre-mer", () => {
    const paris = { id: "paris", latitude: 48.85, longitude: 2.35 };
    const cayenne = { id: "cayenne", latitude: 4.92, longitude: -52.31 };
    const saintDenis = { id: "saint-denis", latitude: -20.88, longitude: 55.45 };
    const saintPierre = { id: "saint-pierre", latitude: -21.34, longitude: 55.48 };
    const alger = { id: "alger", latitude: 36.75, longitude: 3.06 };
    const framedIds = (points: (typeof paris)[]) => framingPoints(points).map((point) => point.id);

    it("un seul point en métropole suffit à écarter l'outre-mer", () => {
      expect(framedIds([saintDenis, saintPierre, paris])).toEqual(["paris"]);
    });

    it("sans point en métropole, cadre sur l'outre-mer", () => {
      expect(framedIds([saintDenis, alger, saintPierre])).toEqual(["saint-denis", "saint-pierre"]);
    });

    it("sur plusieurs territoires, garde celui qui compte le plus de points", () => {
      expect(framedIds([cayenne, saintDenis, saintPierre])).toEqual([
        "saint-denis",
        "saint-pierre",
      ]);
    });

    it("à égalité, garde le même territoire quel que soit l'ordre des ventes", () => {
      expect(framedIds([saintDenis, cayenne])).toEqual(["cayenne"]);
      expect(framedIds([cayenne, saintDenis])).toEqual(["cayenne"]);
    });

    it("aucun point en France : rien à cadrer", () => {
      expect(framedIds([alger])).toEqual([]);
    });
  });

  it("un groupe affiche un nombre de ventes, pas un prix", () => {
    expect(clusterSalesLabel(1)).toBe("1 vente");
    expect(clusterSalesLabel(220)).toBe("220 ventes");
    expect(clusterSalesLabel(220)).not.toMatch(/€|K/);
  });
});
