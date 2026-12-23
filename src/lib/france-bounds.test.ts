import { describe, expect, it } from "vitest";
import { isInFrance, isInMetropolitanFrance, METROPOLITAN_FRANCE_BOUNDS } from "./france-bounds";

describe("limites de la France", () => {
  it("reconnaît Paris, Bordeaux, Ajaccio et Lille comme métropole", () => {
    expect(isInMetropolitanFrance(48.8566, 2.3522)).toBe(true);
    expect(isInMetropolitanFrance(44.8378, -0.5792)).toBe(true);
    expect(isInMetropolitanFrance(41.9192, 8.7386)).toBe(true);
    expect(isInMetropolitanFrance(50.6292, 3.0573)).toBe(true);
  });

  it("écarte l'Afrique du Nord, l'océan et les coordonnées inversées", () => {
    expect(isInMetropolitanFrance(36.75, 3.06)).toBe(false); // Alger
    expect(isInMetropolitanFrance(0, 0)).toBe(false);
    expect(isInMetropolitanFrance(2.3522, 48.8566)).toBe(false); // latitude et longitude inversées
    expect(isInMetropolitanFrance(Number.NaN, 2)).toBe(false);
  });

  it("les bornes entourent la France métropolitaine", () => {
    expect(METROPOLITAN_FRANCE_BOUNDS.south).toBeGreaterThan(40);
    expect(METROPOLITAN_FRANCE_BOUNDS.north).toBeLessThan(52);
  });

  it("compte l'outre-mer en France, mais pas en métropole", () => {
    for (const [latitude, longitude] of [
      [16.24, -61.53], // Pointe-à-Pitre
      [14.6, -61.07], // Fort-de-France
      [4.92, -52.31], // Cayenne
      [-20.88, 55.45], // Saint-Denis
      [-12.78, 45.23], // Mamoudzou
      [46.78, -56.18], // Saint-Pierre
    ]) {
      expect(isInFrance(latitude, longitude)).toBe(true);
      expect(isInMetropolitanFrance(latitude, longitude)).toBe(false);
    }
    expect(isInFrance(36.75, 3.06)).toBe(false); // Alger
    expect(isInFrance(Number.NaN, 55.45)).toBe(false);
    expect(isInFrance(48.85, Number.POSITIVE_INFINITY)).toBe(false);
  });
});
