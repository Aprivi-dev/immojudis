import { describe, expect, it, vi } from "vitest";
import type { AuctionSale } from "@/lib/types";
import { saleForSearchReview } from "@/lib/search/reviewed-sale";
import { salePopupHtml, type MappedSale } from "./map-sale-popup";

const sale = {
  id: "sale-1",
  title: "Studio loué à Lyon",
  property_type: "apartment",
  city: "Lyon",
  department: "69",
  postal_code: "69003",
  address: "12 rue de la République",
  tribunal_city: "Lyon",
  tribunal_name: "Tribunal judiciaire de Lyon",
  latitude: 45.75,
  longitude: 4.85,
  sale_date: "2026-12-10T14:00:00Z",
  starting_price_eur: 80000,
  app_surface_m2: 20,
  habitable_surface_m2: 20,
  rooms_count: 1,
  occupancy_status: "occupied",
  parking_count: 1,
  source_blocks: { dpe_classe: "D" },
  source_blocks_by_source: null,
  documents_rich: null,
} as unknown as AuctionSale;

describe("salePopupHtml", () => {
  const access = { preview: false, analysisLocked: false, detailLoading: false };
  function popup(overrides: Partial<AuctionSale>) {
    vi.stubGlobal("window", { location: { pathname: "/sales", search: "" } });
    const row = { ...saleForSearchReview({ ...sale, ...overrides }, [], "ready") } as MappedSale;
    const html = salePopupHtml(row, null, access);
    vi.unstubAllGlobals();
    return html;
  }
  /** Ligne « commune · tribunal » de la bulle d'une vente. */
  function locationLine(city: string) {
    return popup({ city }).match(/<p class="immo-mapbox-popup-location">([^<]*)<\/p>/)?.[1];
  }

  it("écrit la commune comme la liste, et n'écrit pas une commune vide", () => {
    expect(locationLine("Aix-En-Provence")).toBe("Aix-en-Provence · Lyon");
    expect(locationLine(" - ")).toBe("Lyon");
  });

  it("n'écrit pas de prix au m² pour un droit partiel", () => {
    expect(popup({})).toMatch(/4\s000\s€\/m²/);
    expect(popup({ partial_rights: true })).not.toMatch(/\d\s€\/m²/);
  });
});
