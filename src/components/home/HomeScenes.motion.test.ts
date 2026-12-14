import { readFileSync } from "node:fs";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./HomeScenes.module.css", import.meta.url), "utf8");

/** Les propriétés déclarées dans chaque `@keyframes` de la feuille, à toute profondeur. */
function animatedProperties(): Array<[name: string, properties: string[]]> {
  const keyframes: Array<[string, string[]]> = [];
  postcss.parse(css).walkAtRules(/keyframes$/i, (rule) => {
    const properties: string[] = [];
    rule.walkDecls((declaration) => {
      properties.push(declaration.prop.toLowerCase());
    });
    keyframes.push([rule.params, properties]);
  });
  return keyframes;
}

// Ni `transform`, ni `opacity`, ni `visibility` ne déplacent la mise en page : animer une autre
// propriété (taille, marge, position) fait bouger la page pendant l'ouverture (CLS de 0,22 mesuré à
// 1 440 px, audit du 07/12, n° 36).
const LAYOUT_FREE = new Set(["transform", "opacity", "visibility"]);

describe("accueil : les @keyframes des scènes n'animent rien de la mise en page (audit n° 36)", () => {
  const keyframes = animatedProperties();

  it("la feuille déclare les animations de l'ouverture", () => {
    expect(keyframes.map(([name]) => name)).toEqual(
      expect.arrayContaining(["intro-open", "intro-part", "intro-land"]),
    );
  });

  it.each(keyframes)(
    "@keyframes %s ne déclare que transform, opacity ou visibility",
    (_name, properties) => {
      expect(properties.length).toBeGreaterThan(0);
      expect(properties.filter((property) => !LAYOUT_FREE.has(property))).toEqual([]);
    },
  );
});

// Une visibilité déclarée l'emporte sur celle du parent : un élément de l'ouverture rendu `visible`
// par une animation resterait affiché et peint une fois le voile caché.
it("accueil : aucune @keyframes des scènes n'impose visibility: visible", () => {
  const forced: string[] = [];
  postcss.parse(css).walkAtRules(/keyframes$/i, (rule) => {
    rule.walkDecls("visibility", (declaration) => {
      if (declaration.value.trim() === "visible") forced.push(rule.params);
    });
  });
  expect(forced).toEqual([]);
});
