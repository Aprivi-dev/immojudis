import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Le visuel de tête de fiche (photo, vue 360°, illustration) garde une hauteur propre sur ordinateur :
 * s'il prenait celle de la colonne du texte, il se redimensionnait à chaque chargement ou repli d'un
 * bloc, et la carte Mapbox avec lui. La mise en page se vérifie en navigateur
 * (e2e/sale-photo-block.spec.ts) ; ce test garde la règle dans la feuille de style, sans navigateur.
 */
const css = readFileSync(
  "src/components/sale-detail/SaleDetailPropertyIdentity.module.css",
  "utf8",
);
const desktop = css.slice(css.indexOf("@media (min-width: 1024px)"));
const rule = (selector: string) => {
  const start = desktop.indexOf(`  ${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return desktop.slice(start, desktop.indexOf("}", start));
};

describe("visuel de tête de fiche : hauteur propre", () => {
  it("fixe la hauteur du visuel sur ordinateur, sans l'étirer", () => {
    expect(rule(".stage")).toMatch(/\bheight: \d+px;/);
    expect(rule(".stage")).not.toMatch(/height: (?:auto|100%)|flex:/);
  });

  it("laisse la barre à points remplir le reste de la colonne", () => {
    expect(rule(".bar")).toContain("flex: 1 0 auto;");
  });
});
