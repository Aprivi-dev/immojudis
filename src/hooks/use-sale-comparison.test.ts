// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import { saleForSearchReview } from "@/lib/search/reviewed-sale";
import type { AuctionSale } from "@/lib/types";
import { useSaleComparison } from "./use-sale-comparison";

afterEach(cleanup);

function heldRow(field_key: string): AiReviewProjectionReadModel {
  return {
    auction_sale_id: "a",
    field_key,
    review_state: "unresolved",
    citation_status: "not_required",
    is_publishable: false,
    source_name: null,
    source_url: null,
  };
}

function sale(id: string, overrides: Partial<AuctionSale> = {}): AuctionSale {
  return { id, city: "Bordeaux", property_type: "apartment", ...overrides } as AuctionSale;
}

describe("temporary catalogue comparison", () => {
  it("keeps selection across catalogue rerenders, caps rapid additions and permits replacement", () => {
    const { result, rerender } = renderHook(() => useSaleComparison("anonymous:preview"));
    act(() => {
      for (const id of ["a", "b", "c", "d"]) result.current.toggle(sale(id));
    });
    rerender();
    expect(result.current.items.map((item) => item.id)).toEqual(["a", "b", "c"]);
    act(() => result.current.toggle(sale("b")));
    act(() => result.current.toggle(sale("d")));
    expect(result.current.items.map((item) => item.id)).toEqual(["a", "c", "d"]);
    act(() => result.current.remove("a"));
    expect(result.current.items.map((item) => item.id)).toEqual(["c", "d"]);
    act(() => result.current.clear());
    expect(result.current.items).toEqual([]);
    act(() =>
      result.current.replace(
        ["e", "f", "g", "h"].map((id) => ({
          id,
          city: null,
          department: null,
          propertyType: null,
          venueType: "unknown",
          saleDate: null,
          startingPriceEur: null,
          surfaceM2: null,
          surfaceKind: null,
          occupancy: null,
          rooms: null,
          bedrooms: null,
          bathrooms: null,
        })),
      ),
    );
    expect(result.current.items.map((item) => item.id)).toEqual(["e", "f", "g"]);
  });

  it("never renders the previous selection across account, loading or entitlement changes", () => {
    const renders: string[][] = [];
    const { result, rerender } = renderHook(
      ({ scope }: { scope: string | null }) => {
        const comparison = useSaleComparison(scope);
        renders.push(comparison.items.map((item) => item.id));
        return comparison;
      },
      { initialProps: { scope: "alice:analysis" as string | null } },
    );
    for (const scope of [
      "bob:analysis",
      "bob:discovery",
      null,
      "anonymous:preview",
      "alice:analysis",
    ]) {
      act(() => result.current.toggle(sale("private-selection")));
      renders.length = 0;
      rerender({ scope });
      expect(renders.every((items) => items.length === 0)).toBe(true);
      if (scope == null) {
        act(() => result.current.toggle(sale("ignored-while-loading")));
        expect(result.current.items).toEqual([]);
      }
    }
  });

  it("garde le même `toggle` d'un compte à l'autre, qui agit sur la sélection du compte courant", () => {
    const { result, rerender } = renderHook(
      ({ scope }: { scope: string | null }) => useSaleComparison(scope),
      { initialProps: { scope: null as string | null } },
    );
    // Celui que les cartes ont reçu au premier rendu, avant que le compte ne soit connu.
    const { toggle } = result.current;
    const ids = () => result.current.items.map((item) => item.id);

    act(() => toggle(sale("too-early")));
    rerender({ scope: "alice:analysis" });
    expect(result.current.toggle).toBe(toggle);
    expect(ids()).toEqual([]);

    act(() => ["a", "b", "c", "d"].forEach((id) => toggle(sale(id))));
    expect(ids()).toEqual(["a", "b", "c"]);
    act(() => toggle(sale("b")));
    expect(ids()).toEqual(["a", "c"]);

    rerender({ scope: "bob:analysis" });
    expect(ids()).toEqual([]);
    act(() => toggle(sale("e")));
    expect(ids()).toEqual(["e"]);
    rerender({ scope: "alice:analysis" });
    expect(ids()).toEqual([]);
  });

  it("retains only public facts without inferring missing area or replacing bedrooms with rooms", () => {
    const { result } = renderHook(() => useSaleComparison("alice:analysis"));
    act(() =>
      result.current.toggle(
        sale("a", {
          title: "Secret studio address",
          address: "Private street",
          investment_score: 99,
          lawyer_contact: "private@example.test",
          app_surface_m2: null,
          habitable_surface_m2: 42,
          rooms_count: 1,
          bedrooms_count: null,
          bathrooms_count: 0,
          starting_price_eur: 0,
          app_surface_kind: "habitable",
        }),
      ),
    );
    expect(result.current.items[0]).toEqual({
      id: "a",
      city: "Bordeaux",
      department: null,
      propertyType: "apartment",
      venueType: "unknown",
      saleDate: null,
      closesAt: null,
      startingPriceEur: 0,
      surfaceM2: null,
      surfaceKind: "habitable",
      occupancy: null,
      rooms: 1,
      bedrooms: null,
      bathrooms: 0,
      pointsToVerify: [],
    });
  });

  it("garde le report, les champs retenus par la relecture et les points à vérifier", () => {
    const { result } = renderHook(() => useSaleComparison("alice:analysis"));
    const reviewed = saleForSearchReview(
      sale("a", {
        status: "postponed",
        starting_price_eur: 90_000,
        occupancy_status: "vacant",
        app_surface_m2: null,
      }),
      [heldRow("sale.starting_price_eur"), heldRow("property.occupancy_status")],
      "ready",
    );
    act(() => result.current.toggle(reviewed));
    expect(result.current.items[0]).toMatchObject({
      startingPriceEur: null,
      occupancy: null,
      postponed: true,
      withheld: ["price", "occupancy"],
      pointsToVerify: ["surface", "occupancy"],
    });
  });

  it("ne donne pas de points à une vente passée : ils n'ont pas été évalués", () => {
    const { result } = renderHook(() => useSaleComparison("anonymous:preview"));
    act(() => result.current.toggle(sale("a", { sale_date: "2020-03-04T09:00:00.000Z" })));
    expect(result.current.items[0].pointsToVerify).toBeUndefined();
  });

  it("discards invalid numeric and date values", () => {
    const { result } = renderHook(() => useSaleComparison("anonymous:preview"));
    act(() =>
      result.current.toggle(
        sale("a", {
          app_surface_m2: Infinity,
          starting_price_eur: NaN,
          rooms_count: -2,
          bedrooms_count: 1.5,
          bathrooms_count: Infinity,
          sale_date: "invalid",
        }),
      ),
    );
    expect(result.current.items[0]).toMatchObject({
      surfaceM2: null,
      startingPriceEur: null,
      rooms: null,
      bedrooms: null,
      bathrooms: null,
      saleDate: null,
    });
  });
});
