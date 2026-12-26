// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import { buildPlanning, plannedSales } from "@/lib/favorite-planning";
import type { FavoriteSale } from "@/lib/favorites";
import type { AuctionSale } from "@/lib/types";

// Une même vente ouverte aux offres du 21 au 27 décembre, lue par tous les écrans : chacun doit suivre
// la clôture, et aucun ne doit la dire passée pendant que la pastille compte encore les jours.

vi.mock("next/dynamic", async () => {
  const actual = await vi.importActual<typeof import("next/dynamic")>("next/dynamic");
  const compact = await import("./search/CompactResults");
  return {
    default: (loader: Parameters<typeof actual.default>[0], options?: object) =>
      String(loader).includes("CompactResults")
        ? compact.CompactResults
        : actual.default(loader, options),
  };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/hooks/use-viewed-sales", () => ({ useViewedSales: () => ({ isViewed: () => false }) }));
// Le comparateur lit ses faits à l'ouverture. Aucune réponse ici : arrivée après la fin du fichier, elle écrirait dans
// une page qui n'existe plus.
const noAnswer = vi.hoisted(() => () => new Promise<never>(() => {}));
vi.mock("@/lib/search/comparison-facts", () => ({
  fetchComparedDetails: noAnswer,
  fetchComparedMarketBand: noAnswer,
}));
vi.mock("@/lib/search/pepite-filter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/search/pepite-filter")>()),
  fetchPepiteSaleIds: noAnswer,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

import { FavoritePlanning } from "./FavoritePlanning";
import { saleDeadline } from "./SalePublicDeadline";
import { salePopupHtml, type MappedSale } from "./search/map-sale-popup";
import { SearchResultsList } from "./search/SearchResultsList";
import { SaleComparisonTable } from "./search/SaleComparisonTable";
import { saleForSearchReview } from "@/lib/search/reviewed-sale";
import { useSaleComparison } from "@/hooks/use-sale-comparison";

const OPENS = "2026-12-21T13:00:00Z";
const DURING = "2026-12-22T09:00:00Z";
const AFTER = "2026-12-27T17:00:00Z";

function openSale(closes_at: string, fields: Partial<AuctionSale> = {}): AuctionSale {
  return {
    id: "fenetre",
    city: "Bordeaux",
    department: "33",
    property_type: "house",
    starting_price_eur: 90_000,
    app_surface_m2: 60,
    app_surface_kind: "habitable",
    sale_venue_type: "notary",
    status: "upcoming",
    media: [],
    sale_date: OPENS,
    sale_procedure: { sale_window: { opens_at: OPENS, closes_at } },
    ...fields,
  } as unknown as AuctionSale;
}

const severalDays = openSale(AFTER);
const HELD_DATE = {
  auction_sale_id: "fenetre",
  field_key: "sale.sale_date",
  review_state: "unresolved",
  citation_status: "not_required",
  is_publishable: false,
  source_name: null,
  source_url: null,
} as AiReviewProjectionReadModel;

function text(node: Element): string {
  return (node.textContent ?? "").replace(/\s+/g, " ").trim();
}

function listed(
  view: "cards" | "dense" | "table",
  sale: AuctionSale,
  held: AiReviewProjectionReadModel[] = [],
) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SearchResultsList
        sort="relevance"
        onSortChange={vi.fn()}
        sales={[sale]}
        returnTo="/sales"
        locked={false}
        analysisLocked={false}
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
        aiReviewBySaleId={{ [sale.id]: held }}
      />
    </QueryClientProvider>,
  );
  const link = document.getElementById(`sale-card-${sale.id}`)!;
  const row = link.closest(view === "cards" ? "article" : view === "dense" ? "li" : "tr")!;
  return { label: link.getAttribute("aria-label"), text: text(row), row };
}

/** Lignes du planning de la vente ; vide quand elle n'y est pas. */
function planned(sale: AuctionSale): string[] {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <FavoritePlanning
        postponed={[]}
        planning={buildPlanning({
          sales: plannedSales({
            favorites: [{ saleId: sale.id, sale, personalStatus: null } as FavoriteSale],
            unavailableSaleIds: [],
            unlocked: [],
          }),
          now: new Date(),
        })}
        reviewOf={() => ({ aiReviewProjections: [], aiReviewStatus: "ready" })}
      />
    </QueryClientProvider>,
  );
  return [...container.querySelectorAll("article")].map(text);
}

function popup(sale: AuctionSale, held: AiReviewProjectionReadModel[] = []): string {
  return salePopupHtml(saleForSearchReview(sale, held, "ready") as MappedSale, null, {
    preview: false,
    analysisLocked: false,
    detailLoading: false,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(DURING) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("vente ouverte aux offres plusieurs jours", () => {
  it("dit J-5 et la même clôture sur la pastille, la carte et le planning", () => {
    const card = listed("cards", severalDays);
    expect(within(card.row as HTMLElement).getByText("J-5")).toBeTruthy();
    expect(screen.getByTestId("card-facts-line").textContent).toContain("clôture le 27 déc. 2026");
    expect([...card.row.querySelectorAll("dl > div")].map(text)).toContain(
      "Clôture le27 déc. 2627 décembre 2026",
    );
    expect(card.text).not.toMatch(/vente (le|passée)/i);
    cleanup();

    const [row] = planned(severalDays);
    expect(row).toMatch(/^J-5 ?Clôture le 27 décembre 2026 à 18 h 00/);
    expect(row).not.toMatch(/audience|agenda/i);
    expect(saleDeadline(severalDays, new Date())?.label).toBe("Clôture dans 5 jours");
  });

  it("la dit aussi dans la ligne dense, le tableau, la bulle de la carte et le comparateur", () => {
    const dense = listed("dense", severalDays);
    expect(dense.text).toContain("Clôture le 27 déc. 2026");
    cleanup();
    const table = listed("table", severalDays);
    expect(table.text).toContain("Clôture le27 décembre 2026");
    expect(table.text).toContain("J-5");
    cleanup();
    expect(popup(severalDays)).toContain("Clôture le 27 décembre 2026");
    const comparison = renderHook(() => useSaleComparison("catalogue"));
    act(() => comparison.result.current.toggle(severalDays));
    render(
      <SaleComparisonTable
        returnTo="/sales"
        items={comparison.result.current.items}
        viewer={{ kind: "visitor" }}
      />,
    );
    expect(screen.getByText("Clôture le 27 décembre 2026")).toBeTruthy();
  });

  it("nomme la clôture dans le lien lu quand la mise à prix manque", () => {
    const { label } = listed("cards", openSale(AFTER, { starting_price_eur: null }));
    expect(label).toBe("Voir Maison de 60 m² à Bordeaux, clôture le 27 décembre 2026");
  });

  it("est passée partout dès l'heure de la clôture", () => {
    vi.setSystemTime(new Date(AFTER));
    for (const view of ["cards", "dense", "table"] as const) {
      const { text: shown } = listed(view, severalDays);
      expect(shown, view).toContain("Vente passée");
      expect(shown, view).not.toMatch(/clôture|J-/i);
      cleanup();
    }
    expect(planned(severalDays)).toEqual([]);
    expect(saleDeadline(severalDays, new Date())).toBeNull();
  });

  it("ne dit ni la date ni la clôture d'une date retenue par la relecture", () => {
    for (const view of ["cards", "dense", "table"] as const) {
      const held = listed(view, openSale(AFTER, { starting_price_eur: null }), [HELD_DATE]);
      expect(`${held.text} ${held.label}`, view).not.toMatch(/clôture|27 déc|J-\d/i);
      cleanup();
    }
    expect(popup(severalDays, [HELD_DATE])).not.toMatch(/Clôture|décembre/);
  });
});

describe("pastille et date d'accord, même quand la fenêtre n'est pas suivie", () => {
  it.each([
    ["audience au tribunal qui passe minuit", OPENS, "2026-12-21T23:30:00Z", "tribunal", "5h 0m"],
    ["séance propre dans la fenêtre", "2026-12-24T13:00:00Z", AFTER, "notary", "J-3"],
    ["clôture à minuit", OPENS, "2026-12-26T23:00:00Z", "notary", "J-5"],
    ["clôture sans heure, la veille", OPENS, "2026-12-22T00:00:00Z", "notary", "J-1"],
  ] as const)("%s", (_, sale_date, closes_at, sale_venue_type, chip) => {
    vi.setSystemTime(new Date("2026-12-21T08:00:00Z"));
    const sale = openSale(closes_at, { sale_date, sale_venue_type });
    const card = listed("cards", sale);
    expect(within(card.row as HTMLElement).getByText(chip)).toBeTruthy();
    const day = {
      "5h 0m": "vente le 21",
      "J-3": "vente le 24",
      "J-5": "clôture le 26",
      "J-1": "clôture le 22",
    }[chip];
    expect(card.text).toContain(`${day} déc. 2026`);
  });
});

describe("vente ouverte et close le même jour de Paris", () => {
  it("garde la date de vente, sans clôture", () => {
    vi.setSystemTime(new Date("2026-12-21T14:00:00Z"));
    const sameDay = openSale("2026-12-21T17:00:00Z");
    const card = listed("cards", sameDay);
    expect(card.text).toContain("vente le 21 déc. 2026");
    expect(card.text).not.toMatch(/clôture/i);
    cleanup();
    expect(planned(sameDay)[0]).toMatch(/^Aujourd’hui ?21 décembre 2026 à 14 h 00/);
    expect(popup(sameDay)).not.toContain("Clôture");
  });
});
