// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";
import { parisDateKey } from "@/lib/paris-time";
import { salesAgenda } from "@/lib/search/sales-agenda";
import { SearchResultsList } from "./SearchResultsList";

const testState = vi.hoisted(() => {
  const favoriteQuery = { select: vi.fn(), eq: vi.fn(), in: vi.fn() };
  favoriteQuery.select.mockReturnValue(favoriteQuery);
  favoriteQuery.eq.mockReturnValue(favoriteQuery);
  return {
    auth: { current: { user: null as { id: string } | null, loading: false } },
    favoriteQuery,
    supabase: { from: vi.fn(() => favoriteQuery) },
    unlocksOverview: vi.fn(),
  };
});

// Les vues compactes sont chargées à la demande par la liste (`next/dynamic`) : ici, elles sont
// rendues tout de suite pour que les tests lisent les lignes sans attendre le module.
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
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => testState.auth.current }));
vi.mock("@/hooks/use-viewed-sales", () => ({ useViewedSales: () => ({ isViewed: () => true }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: testState.supabase }));
vi.mock("@/lib/client-api", () => ({
  addFavoriteSale: vi.fn(async () => ({})),
  removeFavoriteSale: vi.fn(async () => ({})),
  fetchSaleUnlocksOverview: testState.unlocksOverview,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  testState.auth.current = { user: null, loading: false };
  testState.favoriteQuery.in.mockReset();
  testState.unlocksOverview.mockReset().mockResolvedValue({ status: {}, sales: [] });
});

function makeSale(id: string, fields: Record<string, unknown> = {}): AuctionSale {
  return {
    id,
    city: "Bordeaux",
    department: "33",
    address: "12 rue Secrète",
    property_type: "apartment",
    starting_price_eur: 90_000,
    sale_date: "2099-10-20T07:30:00Z",
    app_surface_m2: 60,
    app_surface_kind: "habitable",
    sale_venue_type: "tribunal",
    occupancy_status: "occupied",
    investment_score: 78,
    media: [],
    ...fields,
  } as unknown as AuctionSale;
}

type ListProps = Partial<React.ComponentProps<typeof SearchResultsList>>;

const VISITOR = { locked: true, analysisLocked: true } as const;
const DISCOVERY = { locked: false, analysisLocked: true } as const;
const ANALYSIS = { locked: false, analysisLocked: false } as const;

/**
 * La liste en vue agenda (ou en liste dense, `layout`), avec l'agenda tel que la page le calcule
 * (`salesAgenda`) ; `totalCount` : total de la recherche (une page par défaut).
 */
function renderList(
  sales: AuctionSale[],
  {
    totalCount = sales.length,
    layout = "agenda",
    ...props
  }: Omit<ListProps, "view"> & { totalCount?: number; layout?: "dense" | "agenda" } = {},
) {
  const view =
    layout === "agenda"
      ? salesAgenda(
          sales,
          {
            aiReviewBySaleId: props.aiReviewBySaleId,
            aiReviewStatus: props.aiReviewStatus ?? "disabled",
          },
          {
            today: parisDateKey(new Date()),
            page: 1,
            pageSize: 24,
            pageLength: sales.length,
            totalCount,
          },
        )
      : layout;
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SearchResultsList
        sort="sale_date_asc"
        onSortChange={vi.fn()}
        sales={sales}
        returnTo="/sales?view=agenda"
        {...VISITOR}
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
        {...props}
      />
    </QueryClientProvider>,
  );
}

const DAY_SALES = [
  makeSale("tribunal-1"),
  makeSale("notaire-1", { sale_venue_type: "notary", sale_date: "2099-10-20T13:00:00Z" }),
  makeSale("notaire-2", { sale_venue_type: "notary", sale_date: "2099-11-02T09:00:00Z" }),
  makeSale("sans-date", { sale_date: null }),
];

const dayHeadings = () =>
  screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);

describe("vue « Agenda » : les ventes regroupées par jour de vente", () => {
  it("titre chaque jour (h3 sous le h2 des résultats), avec sa date machine et son nombre de ventes", () => {
    renderList(DAY_SALES);
    expect(screen.getByRole("heading", { level: 2, name: "Résultats" })).toBeTruthy();
    expect(dayHeadings()).toEqual([
      "mardi 20 octobre 2099 · 2 ventes",
      "lundi 2 novembre 2099 · 1 vente",
      "Date à confirmer · 1 vente",
    ]);
    const [first, second, undated] = screen.getAllByRole("heading", { level: 3 });
    expect(first.querySelector("time")?.getAttribute("dateTime")).toBe("2099-10-20");
    expect(second.querySelector("time")?.getAttribute("dateTime")).toBe("2099-11-02");
    expect(undated.querySelector("time")).toBeNull();
    // Ni grille ni calendrier : des titres et des listes, dans l'ordre de lecture.
    expect(screen.queryByRole("grid")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(document.body.textContent).not.toMatch(/audience/i);
  });

  it("met ensemble les ventes du jour, au tribunal comme chez le notaire, dans une liste nommée par le jour", () => {
    renderList(DAY_SALES);
    const day = screen.getByRole("list", { name: "mardi 20 octobre 2099 · 2 ventes" });
    expect(
      within(day)
        .getAllByRole("link")
        .map((link) => link.id),
    ).toEqual(["sale-card-tribunal-1", "sale-card-notaire-1"]);
    expect(screen.getByRole("list", { name: "Date à confirmer · 1 vente" })).toBeTruthy();
    // Une ancre par vente, comme dans la liste dense.
    for (const sale of DAY_SALES) {
      expect(document.querySelectorAll(`[id="sale-card-${sale.id}"]`)).toHaveLength(1);
    }
  });

  it("dit « sur cette page » quand la recherche a plusieurs pages", () => {
    renderList(DAY_SALES, { totalCount: 30 });
    expect(dayHeadings()).toEqual([
      "mardi 20 octobre 2099 · 2 ventes sur cette page",
      "lundi 2 novembre 2099 · 1 vente sur cette page",
      "Date à confirmer · 1 vente sur cette page",
    ]);
  });

  it.each([
    ["visiteur", VISITOR],
    ["Découverte", DISCOVERY],
    ["Analyse", ANALYSIS],
  ] as const)(
    "montre à un compte %s exactement la ligne de la liste dense, rien de plus",
    async (_, access) => {
      if (!access.locked) {
        testState.auth.current = { user: { id: "user-a" }, loading: false };
        testState.favoriteQuery.in.mockResolvedValue({
          data: [{ sale_id: "notaire-1" }],
          error: null,
        });
      }
      const excludedNoteFor = (sale: AuctionSale) =>
        sale.id === "notaire-1" ? "Contraire à vos choix : Bien occupé" : null;
      const props = { ...access, excludedNoteFor: access.locked ? undefined : excludedNoteFor };
      const rowsOf = async (view: "dense" | "agenda") => {
        const { container, unmount } = renderList(DAY_SALES, { ...props, layout: view });
        if (!access.locked) {
          await waitFor(() =>
            expect(screen.getByRole("button", { name: "Retirer des favoris" })).toBeTruthy(),
          );
        }
        const rows = Object.fromEntries(
          [...container.querySelectorAll("ul > li")].map((row) => [
            row.querySelector("a")?.id,
            row.outerHTML,
          ]),
        );
        unmount();
        return rows;
      };
      const dense = await rowsOf("dense");
      const agenda = await rowsOf("agenda");
      expect(Object.keys(agenda).sort()).toEqual(Object.keys(dense).sort());
      for (const id of Object.keys(dense)) expect(agenda[id]).toBe(dense[id]);
      const text = Object.values(agenda).join(" ");
      // Rien que la carte cache : occupation (hors note de l'offre Analyse), adresse, score, heure.
      expect(text).not.toContain("Secrète");
      expect(text).not.toMatch(/\b78\b/);
      expect(text).not.toMatch(/\d\s?h\s?\d|\d{1,2}:\d{2}/);
      if (access.locked) expect(text).not.toMatch(/occup/i);
      else expect(text).toContain("Contraire à vos choix : Bien occupé");
    },
  );

  it("ne révèle jamais une date retenue par la relecture IA : la vente va dans « Date à confirmer »", () => {
    const retained = makeSale("retenue", { sale_date: "2099-10-21T09:00:00Z" });
    const projection: AiReviewProjectionReadModel = {
      auction_sale_id: retained.id,
      field_key: "sale.sale_date",
      review_state: "unresolved",
      citation_status: "not_required",
      is_publishable: false,
      source_name: "AGRASC",
      source_url: "https://a.fr/1",
    };
    const { container } = renderList([makeSale("libre"), retained], {
      ...ANALYSIS,
      aiReviewBySaleId: { [retained.id]: [projection] },
      aiReviewStatus: "ready",
    });
    expect(dayHeadings()).toEqual([
      "mardi 20 octobre 2099 · 1 vente",
      "Date à confirmer · 1 vente",
    ]);
    const undated = screen.getByRole("list", { name: "Date à confirmer · 1 vente" });
    expect(within(undated).getByRole("link").id).toBe("sale-card-retenue");
    for (const hidden of ["21 oct", "21 octobre", "mercredi", "2099-10-21"]) {
      expect(container.innerHTML).not.toContain(hidden);
    }
  });

  it("montre un squelette sans lien pendant le chargement, puis l'état vide de la liste sans résultat", () => {
    const { container, unmount } = renderList([], { isLoading: true });
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryAllByRole("heading", { level: 3 })).toHaveLength(0);
    expect(container.querySelector('[aria-hidden="true"] ul li')).toBeTruthy();
    unmount();
    renderList([]);
    expect(screen.queryAllByRole("list")).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "Aucune vente trouvée" })).toBeTruthy();
  });
});
