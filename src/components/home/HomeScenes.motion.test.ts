import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve("src/components/home/HomeScenes.module.css"), "utf8");

/** Les propriétés animées par chaque `@keyframes` de la feuille. */
function animatedProperties(): Array<[name: string, properties: string[]]> {
  return [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\n\}/g)].map(([, name, body]) => [
    name,
    [...body.matchAll(/^\s*([a-z-]+)\s*:/gm)].map(([, property]) => property),
  ]);
}

// Ni `transform`, ni `opacity`, ni `visibility` ne déplacent la mise en page : animer une autre
// propriété (taille, marge, position) fait bouger la page pendant l'ouverture (CLS de 0,22 mesuré à
// 1 440 px, audit du 07/12, n° 36).
const LAYOUT_FREE = new Set(["transform", "opacity", "visibility"]);

describe("accueil : l'ouverture et les scènes ne décalent pas la page (audit n° 36)", () => {
  const keyframes = animatedProperties();

  it("la feuille déclare les animations de l'ouverture", () => {
    expect(keyframes.map(([name]) => name)).toEqual(
      expect.arrayContaining(["intro-open", "intro-part", "intro-land"]),
    );
  });

  it.each(keyframes)(
    "@keyframes %s n'anime que transform, opacity ou visibility",
    (_name, properties) => {
      expect(properties.length).toBeGreaterThan(0);
      expect(properties.filter((property) => !LAYOUT_FREE.has(property))).toEqual([]);
    },
  );
});
