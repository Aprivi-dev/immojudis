// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";

const facts = vi.hoisted(() => ({ spy: vi.fn() }));

// La même fonction pour les deux vues : chaque appel est relevé, puis la fonction réelle répond.
vi.mock("./listing-row-facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./listing-row-facts")>();
  return {
    ...actual,
    listingRowFacts: (...args: Parameters<typeof actual.listingRowFacts>) => {
      facts.spy(...args);
      return actual.listingRowFacts(...args);
    },
  };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/hooks/use-viewed-sales", () => ({ useViewedSales: () => ({ isViewed: () => false }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

import { listingRowFacts } from "./listing-row-facts";
import { SearchResultsDenseList } from "./SearchResultsDenseList";
import { SearchResultsTable } from "./SearchResultsTable";

afterEach(() => {
  cleanup();
  facts.spy.mockClear();
});

function makeSale(id: string, fields: Record<string, unknown> = {}): AuctionSale {
  return {
    id,
    city: "Aix-En-Provence",
    department: "13",
    property_type: "apartment",
    starting_price_eur: 90_000,
    sale_date: "2099-10-20T09:00:00Z",
    app_surface_m2: 60,
    app_surface_kind: "habitable",
    sale_venue_type: "tribunal",
    source_name: "Source",
    source_url: "https://a.fr/1",
    media: [],
    ...fields,
  } as unknown as AuctionSale;
}

function blocked(saleId: string, fieldKey: string): AiReviewProjectionReadModel {
  return {
    auction_sale_id: saleId,
    field_key: fieldKey as AiReviewProjectionReadModel["field_key"],
    review_state: "unresolved",
    citation_status: "not_required",
    is_publishable: false,
    source_name: "Source",
    source_url: "https://a.fr/1",
  };
}

const ready = { aiReviewStatus: "ready" as const, pepite: false, pepiteFloodExposed: false };

describe("listingRowFacts : les faits d'une ligne", () => {
  it("lit commune, département, type, surface, prix, prix au m² et date d'une vente au tribunal", () => {
    expect(listingRowFacts(makeSale("a"), { locked: true, ...ready })).toMatchObject({
      linkLabel: "Voir Appartement à Aix-en-Provence, 90\u202f000\u00a0€",
      typeLabel: "Appartement",
      surfaceText: "60 m²",
      city: "Aix-en-Provence",
      departmentLine: "Département 13",
      departmentCode: "13",
      priceLabel: "Mise à prix",
      pricePerM2: 1500,
      dateText: "20 octobre 2099",
      shortDate: "20 oct. 2099",
      blocked: { type: false, city: false, surface: null, price: false, date: false },
    });
  });

  it("reprend les règles de la carte quand une valeur manque ou ne se compare pas", () => {
    const notary = listingRowFacts(makeSale("n", { sale_venue_type: "notary" }), {
      locked: true,
      ...ready,
    });
    expect(notary.priceLabel).toBe("Prix publié");
    const state = listingRowFacts(
      makeSale("s", { sale_venue_type: "state", starting_price_eur: null }),
      { locked: true, ...ready },
    );
    expect(state).toMatchObject({
      priceText: "Prix non publié",
      priceLabel: null,
      pricePerM2: null,
    });
    // Le prix d'un terrain au m² ne se compare pas à celui d'un logement.
    const land = listingRowFacts(
      makeSale("l", { property_type: "land", app_surface_kind: "land", land_surface_m2: 800 }),
      { locked: true, ...ready },
    );
    expect(land.pricePerM2).toBeNull();
    const bare = listingRowFacts(
      makeSale("b", { app_surface_m2: null, city: null, department: null, sale_date: null }),
      { locked: true, ...ready },
    );
    expect(bare).toMatchObject({
      surfaceText: "Surface n.c.",
      city: null,
      departmentLine: null,
      pricePerM2: null,
      dateText: "Date à confirmer",
      shortDate: null,
    });
    const past = listingRowFacts(makeSale("p", { sale_date: "2020-03-04T09:00:00Z" }), {
      locked: true,
      ...ready,
    });
    expect(past).toMatchObject({ dateText: "Vente passée", shortDate: null });
  });

  it("garde bloqués les champs de la relecture IA, et le département avec la commune", () => {
    const fields = [
      "property.property_type",
      "property.city",
      "property.habitable_surface_m2",
      "sale.starting_price_eur",
      "sale.sale_date",
    ];
    const row = listingRowFacts(makeSale("ai"), {
      locked: false,
      aiReviewProjections: fields.map((field) => blocked("ai", field)),
      ...ready,
    });
    expect(row.blocked).toEqual({
      type: true,
      city: true,
      surface: "property.habitable_surface_m2",
      price: true,
      date: true,
    });
    // Le prix seul en cours de vérification : pas de prix au m², qui le donnerait.
    const priceOnly = listingRowFacts(makeSale("ai"), {
      locked: false,
      aiReviewProjections: [blocked("ai", "sale.starting_price_eur")],
      ...ready,
    });
    expect(priceOnly).toMatchObject({ pricePerM2: null, surfaceText: "60 m²" });
    expect(row).toMatchObject({
      departmentLine: null,
      departmentCode: null,
      pricePerM2: null,
      linkLabel: "Voir À confirmer",
    });
  });
});

function withClient(children: ReactNode) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

const Heart = () => <button type="button">Cœur</button>;

/** Les mêmes ventes, les mêmes droits et la même relecture, données aux deux vues compactes. */
function shared(sales: AuctionSale[], locked: boolean) {
  return {
    sales,
    returnTo: "/sales?view=list",
    locked,
    analysisLocked: locked,
    isLoading: false,
    selectedSaleId: null,
    hoveredSaleId: null,
    onHover: vi.fn(),
    onSelect: vi.fn(),
    unlockedIds: new Set<string>(),
    pepiteSaleIds: new Set([sales[1].id]),
    pepiteExposedSaleIds: new Set<string>(),
    favoriteIds: new Set<string>(),
    favoriteScope: null,
    FavoriteButton: Heart,
    aiReviewBySaleId: {
      [sales[2].id]: [blocked(sales[2].id, "property.property_type")],
      [sales[3].id]: [blocked(sales[3].id, "sale.starting_price_eur")],
    },
    aiReviewStatus: "ready" as const,
  };
}

describe("parité : la ligne dense et la ligne du tableau disent les mêmes faits", () => {
  const sales = [
    makeSale("sale-a"),
    makeSale("sale-pepite", { city: "Lyon", department: "69" }),
    makeSale("sale-type", { sale_venue_type: "notary" }),
    makeSale("sale-price", { app_surface_m2: null }),
    makeSale("sale-state", { sale_venue_type: "state", starting_price_eur: null }),
  ];

  it.each([true, false])(
    "lues par la même fonction, avec les mêmes arguments (visiteur : %s)",
    (locked) => {
      render(withClient(<SearchResultsTable {...shared(sales, locked)} />));
      const tableCalls = facts.spy.mock.calls.map((call) => [...call]);
      const tableLabels = within(screen.getByRole("table"))
        .getAllByRole("link")
        .map((link) => link.getAttribute("aria-label"));
      const tableRows = within(screen.getAllByRole("rowgroup")[1]).getAllByRole("row");
      cleanup();
      facts.spy.mockClear();

      render(withClient(<SearchResultsDenseList {...shared(sales, locked)} />));
      const denseCalls = facts.spy.mock.calls.map((call) => [...call]);
      const list = screen.getByRole("list", { name: "Résultats en liste" });
      const denseLabels = within(list)
        .getAllByRole("link")
        .map((link) => link.getAttribute("aria-label"));

      expect(tableCalls).toHaveLength(sales.length);
      expect(denseCalls).toEqual(tableCalls);
      expect(denseLabels).toEqual(tableLabels);

      // Ce que chaque ligne montre de ces faits se retrouve dans l'autre vue.
      const denseRows = within(list).getAllByRole("listitem");
      sales.forEach((sale, index) => {
        const row = listingRowFacts(...(tableCalls[index] as Parameters<typeof listingRowFacts>));
        for (const text of [
          row.blocked.type ? "Type de bien à confirmer" : row.typeLabel,
          row.surfaceText,
          row.blocked.price ? null : row.priceText,
          row.city,
        ]) {
          if (!text) continue;
          expect(tableRows[index].textContent, `${sale.id} (tableau)`).toContain(text);
          expect(denseRows[index].textContent, `${sale.id} (liste)`).toContain(text);
        }
      });
    },
  );
});
