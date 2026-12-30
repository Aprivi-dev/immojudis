// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";

// Les vues compactes sont chargées à la demande par la liste (`next/dynamic`) : ici, elles sont
// rendues tout de suite. Les autres imports dynamiques gardent leur comportement.
vi.mock("next/dynamic", async () => {
  const actual = await vi.importActual<typeof import("next/dynamic")>("next/dynamic");
  const compact = await import("./CompactResults");
  return {
    default: (loader: Parameters<typeof actual.default>[0], options?: object) =>
      String(loader).includes("CompactResults")
        ? compact.CompactResults
        : actual.default(loader, options),
  };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/hooks/use-viewed-sales", () => ({ useViewedSales: () => ({ isViewed: () => false }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

import { listingRowFacts } from "./listing-row-facts";
import { SearchResultsList } from "./SearchResultsList";

afterEach(cleanup);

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
    expect(listingRowFacts(makeSale("a"), ready)).toMatchObject({
      linkLabel: "Voir Appartement de 60 m² à Aix-en-Provence, 90\u202f000\u00a0€",
      typeLabel: "Appartement",
      surfaceText: "60\u00a0m²",
      city: "Aix-en-Provence",
      place: "Aix-en-Provence",
      departmentLine: "Bouches-du-Rhône (13)",
      placeLine: "Aix-en-Provence (13)",
      priceLabel: "Mise à prix",
      pricePerM2: 1500,
      dateText: "20 octobre 2099",
      shortDate: "20 oct. 2099",
      blocked: { type: false, city: false, surface: null, price: false, date: false },
    });
  });

  it("reprend les règles de la carte quand une valeur manque ou ne se compare pas", () => {
    const notary = listingRowFacts(makeSale("n", { sale_venue_type: "notary" }), ready);
    expect(notary.priceLabel).toBe("Prix publié");
    const state = listingRowFacts(
      makeSale("s", { sale_venue_type: "state", starting_price_eur: null }),
      ready,
    );
    expect(state).toMatchObject({
      priceText: "Prix non publié",
      priceLabel: null,
      pricePerM2: null,
    });
    // Le prix d'un terrain au m² ne se compare pas à celui d'un logement.
    const land = listingRowFacts(
      makeSale("l", { property_type: "land", app_surface_kind: "land", land_surface_m2: 800 }),
      ready,
    );
    expect(land.pricePerM2).toBeNull();
    const bare = listingRowFacts(
      makeSale("b", { app_surface_m2: null, city: null, department: null, sale_date: null }),
      ready,
    );
    expect(bare).toMatchObject({
      surfaceText: "Surface non précisée",
      city: null,
      place: "Localisation à préciser",
      departmentLine: null,
      placeLine: "Localisation à préciser",
      pricePerM2: null,
      dateText: "Date à confirmer",
      shortDate: null,
    });
    const past = listingRowFacts(makeSale("p", { sale_date: "2020-03-04T09:00:00Z" }), ready);
    expect(past).toMatchObject({ dateText: "Vente passée", shortDate: null });
    // Sans commune, le lieu est le département, nommé comme sur la carte.
    const noCity = listingRowFacts(makeSale("c", { city: null, department: "33" }), ready);
    expect(noCity).toMatchObject({
      place: "Gironde (33)",
      departmentLine: null,
      placeLine: "Gironde (33)",
    });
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
      aiReviewProjections: [blocked("ai", "sale.starting_price_eur")],
      ...ready,
    });
    expect(priceOnly).toMatchObject({ pricePerM2: null, surfaceText: "60\u00a0m²" });
    expect(row).toMatchObject({
      place: "Localisation à préciser",
      departmentLine: null,
      placeLine: "Localisation à préciser",
      pricePerM2: null,
      linkLabel: "Voir Type de bien à confirmer",
    });
  });
});

const PROFILES = {
  visiteur: { locked: true, analysisLocked: true },
  Découverte: { locked: false, analysisLocked: true },
  Analyse: { locked: false, analysisLocked: false },
} as const;

/** Une annonce dont le titre de la source dit ce que la liste retient : occupation et adresse. */
function realisticSale(fields: Record<string, unknown> = {}) {
  return makeSale("s1", {
    city: "Bordeaux",
    department: "33",
    occupancy_status: "occupied",
    address: "12 rue Secrète",
    title: "Appartement occupé de 60 m² au 12 rue Secrète",
    media: [{ type: "image", url: "https://images.example.test/1.jpg" }],
    ...fields,
  });
}

/** Ce qu'une vue montre d'une vente : texte, nom du lien, et tous les `aria-label`, `title`, `alt`. */
function shown(
  view: "cards" | "dense" | "table",
  sale: AuctionSale,
  profile: keyof typeof PROFILES,
  heldFields: string[],
) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SearchResultsList
        sort="relevance"
        onSortChange={vi.fn()}
        sales={[sale]}
        returnTo="/sales"
        {...PROFILES[profile]}
        isLoading={false}
        error={null}
        selectedSaleId={null}
        hoveredSaleId={null}
        onHover={vi.fn()}
        onSelect={vi.fn()}
        comparedSaleIds={[]}
        comparisonDisabled={false}
        onToggleComparison={vi.fn()}
        view={view}
        aiReviewStatus="ready"
        aiReviewBySaleId={{ [sale.id]: heldFields.map((field) => blocked(sale.id, field)) }}
      />
    </QueryClientProvider>,
  );
  const link = document.getElementById(`sale-card-${sale.id}`)!;
  const scope = link.closest(view === "cards" ? "article" : view === "dense" ? "li" : "tr")!;
  const attributes = [...scope.querySelectorAll("[aria-label], [title], [alt]")].flatMap((node) =>
    ["aria-label", "title", "alt"].map((name) => node.getAttribute(name) ?? ""),
  );
  expect(view !== "cards" || scope.querySelector("img[alt]") !== null).toBe(true);
  const result = {
    label: link.getAttribute("aria-label") ?? "",
    all: [scope.textContent ?? "", ...attributes].join(" | ").replace(/\s+/g, " "),
  };
  cleanup();
  return result;
}

describe("parité : la ligne dense et le tableau ne montrent rien que la carte ne montre pas", () => {
  const cases = [
    {
      name: "sans relecture",
      sale: realisticSale(),
      held: [],
      label: /^Voir Appartement de 60 m² à Bordeaux, 90\s000\s€$/,
      absent: [/rue Secrète/, /Appartement occupé/],
      present: ["Bordeaux"],
    },
    {
      name: "mise à prix seule en cours de vérification",
      sale: realisticSale(),
      held: ["sale.starting_price_eur"],
      label: /^Voir Appartement de 60 m² à Bordeaux, vente le 20 octobre 2099$/,
      absent: [/90\s000/, /€\/m²/, /rue Secrète/, /Appartement occupé/],
      present: ["Bordeaux"],
    },
    {
      name: "surface et occupation en cours de vérification",
      sale: realisticSale(),
      held: ["property.habitable_surface_m2", "property.occupancy_status"],
      label: /^Voir Appartement à Bordeaux, 90\s000\s€$/,
      absent: [/60\sm²/, /occupé/i, /€\/m²/, /rue Secrète/],
      present: ["Bordeaux"],
    },
    {
      name: "type en cours de vérification, titre « Studio » sans surface publiée",
      sale: realisticSale({ title: "Studio", app_surface_m2: null }),
      held: ["property.property_type"],
      label: /^Voir Type de bien à confirmer à Bordeaux, 90\s000\s€$/,
      absent: [/estimé/i, /20\sm²/, /studio/i],
      present: ["Bordeaux"],
    },
    {
      name: "pièces en cours de vérification, une pièce sans surface publiée",
      sale: realisticSale({ title: null, app_surface_m2: null, rooms_count: 1 }),
      held: ["property.rooms_count"],
      label: /^Voir Appartement à Bordeaux, 90\s000\s€$/,
      absent: [/estimé/i, /20\sm²/],
      present: ["Bordeaux"],
    },
    {
      name: "commune absente",
      sale: realisticSale({ city: null }),
      held: [],
      label: /^Voir Appartement de 60 m², 90\s000\s€$/,
      absent: [/rue Secrète/, /Appartement occupé/, /Localisation à préciser/],
      present: ["Gironde (33)"],
    },
  ];
  // Ce qu'une vue compacte peut dire d'une vente, si la carte le dit aussi.
  const probes = [
    /60\sm²/,
    /90\s000/,
    /€\/m²/,
    /occupé/i,
    /rue Secrète/,
    /Bordeaux/,
    /Gironde/,
    /2099/,
  ];

  for (const testCase of cases) {
    it.each(Object.keys(PROFILES) as (keyof typeof PROFILES)[])(
      `${testCase.name} (%s)`,
      (profile) => {
        const card = shown("cards", testCase.sale, profile, testCase.held);
        const dense = shown("dense", testCase.sale, profile, testCase.held);
        const table = shown("table", testCase.sale, profile, testCase.held);
        for (const [view, seen] of Object.entries({ card, dense, table })) {
          expect(seen.label, view).toMatch(testCase.label);
          for (const pattern of testCase.absent) expect(seen.all, view).not.toMatch(pattern);
          for (const text of testCase.present) expect(seen.all, view).toContain(text);
        }
        for (const pattern of probes) {
          if (pattern.test(dense.all) || pattern.test(table.all)) {
            expect(card.all, String(pattern)).toMatch(pattern);
          }
        }
      },
    );
  }
});
