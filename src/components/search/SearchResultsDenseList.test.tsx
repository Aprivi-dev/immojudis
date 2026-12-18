// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";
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
    push: vi.fn(),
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
  useRouter: () => ({ push: testState.push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  testState.auth.current = { user: null, loading: false };
  testState.favoriteQuery.in.mockReset();
  testState.unlocksOverview.mockReset().mockResolvedValue({ status: {}, sales: [] });
  testState.push.mockReset();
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

function renderDense(sales: AuctionSale[], props: ListProps = {}) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SearchResultsList
        sort="relevance"
        onSortChange={vi.fn()}
        sales={sales}
        returnTo="/sales?view=list"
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
        view="dense"
        {...props}
      />
    </QueryClientProvider>,
  );
}

const rows = () =>
  within(screen.getByRole("list", { name: "Résultats en liste" })).getAllByRole("listitem");

describe("vue « liste » sur mobile : la liste dense", () => {
  it("est une liste nommée, une ligne par annonce, sans photo, sans carte, sans tableau", () => {
    const { container } = renderDense([makeSale("sale-a"), makeSale("sale-b")]);
    expect(rows()).toHaveLength(2);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: /Comparer/ })).toBeNull();
  });

  it("donne à un visiteur la date, le type, la surface, la commune et les prix, sans heure", () => {
    renderDense([makeSale("sale-a")]);
    const [row] = rows();
    const text = row.textContent ?? "";
    expect(text).toContain("Appartement");
    expect(text).toMatch(/60\s*m²/);
    expect(text).toContain("Bordeaux (33)");
    expect(text).toMatch(/90\s000\s€/);
    expect(text).toContain("mise à prix");
    expect(text).toMatch(/1\s500\s€\/m²/);
    // Le pavé de date : jour, mois, année (heure de Paris), et aucune heure ni compte à rebours.
    expect(text).toMatch(/20oct\.2099/);
    expect(text).not.toMatch(/\d\s?h\s?\d|\d{1,2}:\d{2}|J-\d|heure/);
    // Rien que la carte cache à un visiteur : occupation, adresse, score ; ni « Vu » ni ligne d'accès.
    expect(text).not.toMatch(/occup/i);
    expect(text).not.toContain("Secrète");
    expect(text).not.toContain("78");
    expect(text).not.toContain("Vu");
  });

  it("sans commune, dit le département comme la carte : nom et code", () => {
    renderDense([
      makeSale("no-city", { city: null }),
      makeSale("nothing", { city: null, department: null }),
    ]);
    const [noCity, nothing] = rows();
    expect(noCity.textContent).toContain("Gironde (33)");
    expect(noCity.textContent).not.toMatch(/Département|Localisation à préciser/);
    expect(nothing.textContent).toContain("Localisation à préciser");
  });

  it("couvre la ligne d'un lien vers la fiche, nommé comme celui de la carte, avec l'ancre du retour", () => {
    const onSelect = vi.fn();
    renderDense([makeSale("sale-a")], { onSelect });
    const link = within(rows()[0]).getByRole("link");
    expect(link.getAttribute("aria-label")).toMatch(
      /^Voir Appartement de 60 m² à Bordeaux, 90\s000\s€$/,
    );
    expect(link.getAttribute("id")).toBe("sale-card-sale-a");
    expect(link.getAttribute("href")).toBe("/sales/sale-a");
    fireEvent.pointerEnter(link);
    expect(link.getAttribute("href")).toBe("/sales/sale-a?from=%2Fsales%3Fview%3Dlist");
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(onSelect).toHaveBeenCalledWith("sale-a");
  });

  it("met le cœur à part du lien ; un visiteur est envoyé créer un compte", () => {
    renderDense([makeSale("sale-a")]);
    const [row] = rows();
    const heart = within(row).getByRole("button", { name: "Ajouter aux favoris" });
    expect(within(row).getByRole("link").contains(heart)).toBe(false);
    expect(heart.className).toMatch(/\bh-11\b/);
    expect(heart.className).toMatch(/\bw-11\b/);
    fireEvent.click(heart);
    expect(testState.push).toHaveBeenCalledWith(expect.stringContaining("reason=favori"));
  });

  it("garde les favoris du compte : cœur plein pour la vente suivie", async () => {
    testState.auth.current = { user: { id: "user-a" }, loading: false };
    testState.favoriteQuery.in.mockResolvedValue({ data: [{ sale_id: "sale-b" }], error: null });
    renderDense([makeSale("sale-a"), makeSale("sale-b")], ANALYSIS);
    await waitFor(() =>
      expect(within(rows()[1]).getByRole("button", { name: "Retirer des favoris" })).toBeTruthy(),
    );
    expect(within(rows()[0]).getByRole("button", { name: "Ajouter aux favoris" })).toBeTruthy();
  });

  it("marque les ventes débloquées d'un compte Découverte, sans occupation", async () => {
    testState.auth.current = { user: { id: "user-a" }, loading: false };
    testState.favoriteQuery.in.mockResolvedValue({ data: [], error: null });
    testState.unlocksOverview.mockResolvedValue({ status: {}, sales: [{ id: "sale-b" }] });
    renderDense([makeSale("sale-a"), makeSale("sale-b")], DISCOVERY);
    expect(await screen.findAllByText("Débloquée")).toHaveLength(1);
    const [rowA, rowB] = rows();
    expect(rowB.textContent).toContain("Débloquée");
    expect(rowA.textContent).not.toContain("Débloquée");
    for (const row of [rowA, rowB]) expect(row.textContent).not.toMatch(/occup/i);
  });

  it("ne donne pas l'occupation non plus à l'offre Analyse : la ligne s'en tient à l'essentiel", () => {
    testState.auth.current = { user: { id: "user-a" }, loading: false };
    testState.favoriteQuery.in.mockResolvedValue({ data: [], error: null });
    renderDense([makeSale("sale-a")], ANALYSIS);
    const text = rows()[0].textContent ?? "";
    expect(text).not.toMatch(/occup/i);
    expect(text).toMatch(/20oct\.2099/);
  });

  it("dit « Contraire à vos choix » sous la seule vente concernée, sur une ligne", () => {
    renderDense([makeSale("sale-a"), makeSale("sale-b")], {
      ...ANALYSIS,
      excludedNoteFor: (sale) =>
        sale.id === "sale-b" ? "Contraire à vos choix : Bien occupé, Servitude" : null,
    });
    const [rowA, rowB] = rows();
    expect(rowA.textContent).not.toContain("Contraire à vos choix");
    const note = within(rowB).getByText("Contraire à vos choix : Bien occupé, Servitude");
    expect(note.className).toContain("truncate");
  });

  it("n'affiche pas un champ bloqué par la relecture IA, comme la carte", () => {
    const sale = makeSale("sale-ai", { source_name: "AGRASC", source_url: "https://a.fr/1" });
    const blocked = (field_key: string): AiReviewProjectionReadModel => ({
      auction_sale_id: sale.id,
      field_key: field_key as AiReviewProjectionReadModel["field_key"],
      review_state: "unresolved",
      citation_status: "not_required",
      is_publishable: false,
      source_name: "AGRASC",
      source_url: "https://a.fr/1",
    });
    renderDense([sale], {
      aiReviewBySaleId: {
        [sale.id]: [
          blocked("property.property_type"),
          blocked("property.city"),
          blocked("sale.starting_price_eur"),
          blocked("sale.sale_date"),
          blocked("property.habitable_surface_m2"),
        ],
      },
      aiReviewStatus: "ready",
    });
    const [row] = rows();
    const text = row.textContent ?? "";
    expect(within(row).getByText("Type de bien à confirmer")).toBeTruthy();
    expect(within(row).getByText("Localisation à préciser")).toBeTruthy();
    expect(within(row).getByText("Date à confirmer")).toBeTruthy();
    expect(within(row).getByText("Surface à confirmer")).toBeTruthy();
    for (const hidden of ["Appartement", "Bordeaux", "(33)", "90 000", "€/m²", "oct.", "60 m²"]) {
      expect(text).not.toContain(hidden);
    }
    expect(within(row).getByRole("link").getAttribute("aria-label")).toBe(
      "Voir Type de bien à confirmer",
    );
  });

  it("dit la date en toutes lettres quand il n'y a pas de jour à venir à montrer", () => {
    renderDense([
      makeSale("sale-past", { sale_date: "2020-03-04T09:00:00Z" }),
      makeSale("sale-none", { sale_date: null }),
      makeSale("sale-state", { sale_venue_type: "state", starting_price_eur: null }),
    ]);
    const [past, none, state] = rows();
    expect(past.textContent).toContain("Vente passée");
    expect(past.textContent).not.toContain("2020");
    expect(none.textContent).toContain("Date à confirmer");
    expect(state.textContent).toContain("Prix non publié");
    expect(state.textContent).not.toContain("prix publié");
    expect(state.textContent).not.toContain("€/m²");
  });

  it("surligne la ligne survolée sur la carte et prévient la carte au survol", () => {
    const onHover = vi.fn();
    renderDense([makeSale("sale-a"), makeSale("sale-b")], { hoveredSaleId: "sale-b", onHover });
    const [rowA, rowB] = rows();
    expect(rowB.className).toContain("bg-surface-tint");
    expect(rowA.className).not.toContain("bg-surface-tint");
    fireEvent.mouseEnter(rowA);
    expect(onHover).toHaveBeenLastCalledWith("sale-a");
    fireEvent.mouseLeave(rowA);
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it("montre des lignes de chargement sans lien, puis l'état vide quand il n'y a aucun résultat", () => {
    const { unmount } = renderDense([], { isLoading: true });
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    const skeleton = screen.getByRole("list", { name: "Résultats en liste" }).children;
    expect(skeleton.length).toBeGreaterThan(0);
    expect([...skeleton].every((row) => row.getAttribute("aria-hidden") === "true")).toBe(true);
    unmount();
    renderDense([]);
    expect(screen.queryByRole("list", { name: "Résultats en liste" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Aucune vente trouvée" })).toBeTruthy();
  });
});
