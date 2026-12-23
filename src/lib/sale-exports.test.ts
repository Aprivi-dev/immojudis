import { describe, expect, it } from "vitest";
import { buildSalesCsv } from "@/lib/sale-exports";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { AuctionSale } from "@/lib/types";

describe("prix au m² d'un studio sans surface publiée (CSV)", () => {
  const studio: AuctionSale = {
    ...EXAMPLE_SALE,
    property_type: "studio",
    title: "Studio",
    starting_price_eur: 100_000,
    app_surface_m2: null,
    habitable_surface_m2: null,
    carrez_surface_m2: null,
    rooms_count: null,
  };

  it("n'exporte aucun prix au m² : la surface de 20 m² est présumée, pas mesurée", () => {
    const [header, row] = buildSalesCsv([studio]).split("\n");
    const column = header.split(",").indexOf("prix_m2");
    expect(column).toBeGreaterThan(-1);
    expect(row.split(",")[column]).toBe("");
  });

  it("garde le prix au m² d'un bien dont la surface est publiée", () => {
    const measured = { ...studio, app_surface_m2: 25, app_surface_kind: "habitable" as const };
    const [header, row] = buildSalesCsv([measured]).split("\n");

    expect(row.split(",")[header.split(",").indexOf("prix_m2")]).toBe("4000");
  });

  it("n'exporte aucun prix au m² pour un droit partiel", () => {
    const partial = { ...studio, app_surface_m2: 25, partial_rights: true };
    const [header, row] = buildSalesCsv([partial]).split("\n");

    expect(row.split(",")[header.split(",").indexOf("prix_m2")]).toBe("");
  });
});

describe("sales CSV export", () => {
  it("exports stable headers and escapes CSV cells", () => {
    const sale: AuctionSale = {
      ...EXAMPLE_SALE,
      id: "7d335032-e935-4550-9347-ed22b0f63449",
      title: 'Maison, "rare"',
    };

    const csv = buildSalesCsv([sale], "https://app.immojudis.test");

    expect(csv.split("\n")[0]).toContain("mise_a_prix_eur,date_audience,surface_m2");
    expect(csv).toContain('"Maison, ""rare"""');
    expect(csv).toContain("https://app.immojudis.test/sales/7d335032-e935-4550-9347-ed22b0f63449");
  });

  it("neutralizes spreadsheet formulas in user and source controlled cells", () => {
    const sale: AuctionSale = {
      ...EXAMPLE_SALE,
      title: '=HYPERLINK("https://example.test","ouvrir")',
      city: "+cmd|' /C calc'!A0",
      address: "@SUM(1+1)",
    };

    const csv = buildSalesCsv([sale]);

    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'+cmd|' /C calc'!A0");
    expect(csv).toContain("'@SUM(1+1)");
  });

  it("exports a date-only sale as a day, never as a midnight instant (Petites Affiches)", () => {
    // La date sans heure est stockée à minuit UTC : 01:00 ou 02:00 à Paris, une heure qui n'existe pas.
    const sale: AuctionSale = { ...EXAMPLE_SALE, sale_date: "2026-10-14T00:00:00+00:00" };

    const csv = buildSalesCsv([sale]);

    expect(csv).toContain("14 octobre 2026");
    expect(csv).not.toMatch(/01:00|02:00|T00:00/);
  });
});
