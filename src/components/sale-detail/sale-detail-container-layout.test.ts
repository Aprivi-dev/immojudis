import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Les blocs de la fiche se règlent sur la largeur de leur section, pas sur celle de l'écran : réglés sur
// l'écran, ils s'écrasaient dès qu'une colonne les bordait (« Vos paramètres » lettre par lettre,
// scénarios de travaux en 4 colonnes de 30 px). jsdom ne calcule pas la mise en page : ce test garde
// les règles qui l'empêchent.

const read = (path: string) => readFileSync(path, "utf8");

/** Corps d'une règle CSS de premier niveau (`.part { … }`). */
function rule(css: string, selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
}

const CONTAINER_BLOCKS = [
  "src/components/sale-detail/ListingWorks.module.css",
  "src/components/sale-detail/SimulatorPanels.module.css",
  "src/components/sale-detail/ListingStatistics.module.css",
];

describe("fiche vente : grilles pilotées par la largeur de leur bloc", () => {
  it("met les blocs d'une partie, travaux et financement compris, l'un sous l'autre", () => {
    const layout = read("src/components/sale-detail/SaleDetailLayout.module.css");
    for (const stack of [".part", ".foldContent"]) {
      expect(rule(layout, stack)).toContain("display: grid");
      expect(rule(layout, stack)).not.toContain("grid-template-columns");
    }
    const section = read("src/components/sale-detail/SaleDetailWorksFinancingSection.tsx");
    expect(section.indexOf("<ListingWorks")).toBeLessThan(section.indexOf("<FinancingSimulator"));
  });

  it("imprime les blocs repliés ouverts, sans panneau collant", () => {
    const layout = read("src/components/sale-detail/SaleDetailLayout.module.css");
    const print = layout.slice(layout.indexOf("@media print"));
    expect(print).toMatch(/\.fold:not\(:has\(\.deferred\)\)::details-content \{\s*display: block;/);
    expect(print).toMatch(/\.deferred \{\s*display: none;/);
    expect(print).toMatch(/\.decision \{\s*position: static;/);
  });

  it("fait de chaque partie un conteneur de requêtes", () => {
    const layout = read("src/components/sale-detail/SaleDetailLayout.module.css");
    expect(rule(layout, ".part")).toContain("container-type: inline-size");
  });

  it.each(CONTAINER_BLOCKS)("%s : requêtes de conteneur, aucune largeur d'écran", (path) => {
    const css = read(path);
    expect(css).toContain("container-type: inline-size");
    expect(css).toMatch(/@container \((?:min|max)-width/);
    expect(css).not.toMatch(/@media \((?:min|max)-width/);
    // Les tailles de titre suivent le bloc (cqi), pas la fenêtre (vw).
    expect(css).not.toMatch(/\d+(?:\.\d+)?vw\b/);
    // Les titres ne se coupent pas en plein mot (la fiche impose `overflow-wrap: anywhere`).
    expect(css).toContain("overflow-wrap: break-word");
  });

  it("ouvre les colonnes des grilles seulement au-delà d'une largeur de bloc", () => {
    const works = read("src/components/sale-detail/ListingWorks.module.css");
    expect(rule(works, ".results")).toContain("grid-template-columns: minmax(0, 1fr);");
    const simulator = read("src/components/sale-detail/SimulatorPanels.module.css");
    expect(rule(simulator, ".layout")).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(rule(simulator, ".pair")).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(rule(simulator, ".panel")).toContain("container-type: inline-size");
    const stats = read("src/components/sale-detail/ListingStatistics.module.css");
    for (const grid of [".kpiGrid", ".familyGrid", ".priceMetricGrid"]) {
      expect(rule(stats, grid)).toContain("grid-template-columns: minmax(0, 1fr);");
    }
  });

  it("laisse la pastille passer sous le titre d'une carte", () => {
    const stats = read("src/components/sale-detail/ListingStatistics.module.css");
    expect(stats).toMatch(/\.distributionHeading \{\s*display: flex;\s*flex-wrap: wrap;/);
    const works = read("src/components/sale-detail/ListingWorks.module.css");
    expect(rule(works, ".resultTopline")).toContain("flex-wrap: wrap");
  });

  it("règle les scénarios de travaux, la procédure et l'avocat sur leur conteneur", () => {
    const scenarios = read("src/components/bid-ceiling/BidCeilingWorks.tsx");
    expect(scenarios).toContain("@container");
    expect(scenarios).toContain("@md:grid-cols-2 @5xl:grid-cols-4");
    expect(scenarios).not.toMatch(/\blg:grid-cols-4\b/);
    expect(scenarios).not.toMatch(/text-\[1[01]px\]/);

    const procedure = read("src/components/SaleProcedurePanel.tsx");
    expect(procedure).not.toMatch(/\b(?:sm|lg):grid-cols-/);
    expect(procedure).toContain("@3xl:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]");

    const lawyer = read("src/components/sale-detail/SaleDetailSections.tsx");
    expect(lawyer).not.toMatch(/\blg:grid-cols-/);
    expect(lawyer).toContain("@3xl:grid-cols-2");
  });
});
