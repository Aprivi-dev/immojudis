// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";
import { figurePin, SalesFigure } from "./SalesFigure";

afterEach(cleanup);

const sale = (id: string, latitude: number | null, longitude: number | null) =>
  ({ id, latitude, longitude, city: "Bordeaux", starting_price_eur: 95_000 }) as AuctionSale;

describe("figurePin", () => {
  it("pose les villes au bord du contour là où l'image les montre", () => {
    // Hendaye, Menton et Lauterbourg : les coins sud-ouest, sud-est et nord-est du contour.
    const [hendaye, menton, lauterbourg] = [
      sale("a", 43.36, -1.77),
      sale("b", 43.77, 7.5),
      sale("c", 48.97, 8.18),
    ].map((item) => figurePin(item)!);
    expect(hendaye.x).toBeCloseTo(21, 0);
    expect(hendaye.y).toBeCloseTo(80.9, 0);
    expect(menton.x).toBeCloseTo(85.7, 0);
    expect(menton.y).toBeCloseTo(77, 0);
    expect(lauterbourg.x).toBeCloseTo(90.4, 0);
    expect(lauterbourg.y).toBeCloseTo(23.3, 0);
  });

  it("laisse de côté l'outre-mer et les ventes sans position", () => {
    expect(figurePin(sale("reunion", -20.9, 55.5))).toBeNull();
    expect(figurePin(sale("sans", null, null))).toBeNull();
  });
});

describe("SalesFigure", () => {
  const bordeaux = sale("bordeaux", 44.84, -0.58);

  it("écrit le prix d'une vente, et la ville de celle qui est survolée dans la liste", () => {
    const { container, rerender } = render(<SalesFigure sales={[bordeaux]} />);
    expect(container.textContent).toMatch(/^95\s000\s€$/);
    rerender(<SalesFigure sales={[bordeaux]} activeSaleId="bordeaux" />);
    expect(container.textContent).toMatch(/^95\s000\s€Bordeaux$/);
  });

  it("écrit deux prix voisins de part et d'autre, et tait le troisième jusqu'au survol", () => {
    const west = { ...sale("merignac", 44.83, -0.63), starting_price_eur: 60_000 };
    const between = { ...sale("talence", 44.8, -0.6), starting_price_eur: 70_000 };
    const { container, rerender } = render(<SalesFigure sales={[bordeaux, west, between]} />);
    expect(container.textContent).toMatch(/^95\s000\s€60\s000\s€$/);
    rerender(<SalesFigure sales={[bordeaux, west, between]} activeSaleId="talence" />);
    expect(container.textContent).toMatch(/70\s000\s€Bordeaux$/);
  });

  it("ne montre pas une mise à prix en cours de vérification", () => {
    const projection = {
      auction_sale_id: "bordeaux",
      field_key: "sale.starting_price_eur",
      review_state: "unresolved",
      citation_status: "not_required",
      is_publishable: false,
    } as unknown as AiReviewProjectionReadModel;
    const { container } = render(
      <SalesFigure
        sales={[bordeaux]}
        aiReviewBySaleId={{ bordeaux: [projection] }}
        aiReviewStatus="ready"
      />,
    );
    expect(container.textContent).toBe("");
  });
});
