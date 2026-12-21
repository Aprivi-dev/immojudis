// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FeeRegimesProvider } from "@/components/FeeRegimesProvider";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import { formatStartingPrice } from "@/lib/format";
import * as queryKeys from "@/lib/query-keys";
import { ACCOUNT_ACCESS_LINE } from "@/lib/sale-unlock-account-texts";
import { FREE_ACCESS_LINE } from "@/lib/sale-unlocks";
import type { SearchSortKey } from "@/lib/search/search-url-state";
import type { AuctionSale } from "@/lib/types";
import { ListingCard } from "./SearchResults";
import { SearchResultsList } from "./SearchResultsList";
import { LISTING_LAUNCH_OFFER_LINE, listingAccessLine } from "./listing-text";

const testState = vi.hoisted(() => {
  const favoriteQuery = { select: vi.fn(), eq: vi.fn(), in: vi.fn() };
  favoriteQuery.select.mockReturnValue(favoriteQuery);
  favoriteQuery.eq.mockReturnValue(favoriteQuery);
  return {
    auth: { current: { user: null as { id: string } | null, loading: false } },
    favoriteQuery,
    supabase: { from: vi.fn(() => favoriteQuery) },
    addFavoriteSale: vi.fn(),
    removeFavoriteSale: vi.fn(),
    unlocksOverview: vi.fn(),
    push: vi.fn(),
  };
});

// Les vues compactes sont chargées à la demande par la liste (`next/dynamic`) : ici, elles sont
// rendues tout de suite pour que les tests lisent les lignes sans attendre le module. Les autres
// imports dynamiques gardent leur comportement.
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
vi.mock("@/hooks/use-viewed-sales", () => ({ useViewedSales: () => ({ isViewed: () => false }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: testState.supabase }));
vi.mock("@/lib/client-api", () => ({
  addFavoriteSale: testState.addFavoriteSale,
  removeFavoriteSale: testState.removeFavoriteSale,
  fetchSaleUnlocksOverview: testState.unlocksOverview,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: testState.push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/components/SaleVisual", () => ({
  SaleVisual: () => <div data-testid="sale-visual" />,
}));

afterEach(() => {
  cleanup();
  testState.auth.current = { user: null, loading: false };
  testState.supabase.from.mockClear();
  testState.favoriteQuery.select.mockClear().mockReturnValue(testState.favoriteQuery);
  testState.favoriteQuery.eq.mockClear().mockReturnValue(testState.favoriteQuery);
  testState.favoriteQuery.in.mockReset();
  testState.addFavoriteSale.mockReset().mockResolvedValue({});
  testState.removeFavoriteSale.mockReset().mockResolvedValue({});
  testState.unlocksOverview.mockReset().mockResolvedValue({ status: {}, sales: [] });
  testState.push.mockReset();
});

function makeSale(id: string, fields: Record<string, unknown> = {}): AuctionSale {
  return {
    id,
    city: "Bordeaux",
    department: "33",
    property_type: "apartment",
    starting_price_eur: 90_000,
    sale_date: "2099-10-20T09:00:00Z",
    app_surface_m2: 60,
    app_surface_kind: "habitable",
    sale_venue_type: "tribunal",
    media: [],
    ...fields,
  } as unknown as AuctionSale;
}

type ListProps = Partial<React.ComponentProps<typeof SearchResultsList>>;

/** La liste en tableau ; le même `client` d'un rendu à l'autre la re-rend sans la remonter. */
function tableList(
  sales: AuctionSale[],
  props: ListProps = {},
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return (
    <QueryClientProvider client={client}>
      <SearchResultsList
        sort="relevance"
        onSortChange={vi.fn()}
        sales={sales}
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
        view="table"
        {...props}
      />
    </QueryClientProvider>
  );
}

function renderTable(sales: AuctionSale[], props: ListProps = {}) {
  return render(tableList(sales, props));
}

describe("vue « tableau » des résultats", () => {
  it("est un vrai tableau, avec légende masquée et en-têtes de colonne", () => {
    const { container } = renderTable([makeSale("sale-a")]);

    const table = screen.getByRole("table");
    const caption = table.querySelector("caption");
    expect(caption?.className).toContain("sr-only");
    expect(caption?.textContent).toMatch(/commune/i);

    const headers = Array.from(table.querySelectorAll("thead th"));
    expect(headers.every((th) => th.getAttribute("scope") === "col")).toBe(true);
    // Offre Analyse (liste connectée, rien de verrouillé) : l'occupation et le plafond en plus.
    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Commune",
      "Type de bien",
      "Surface",
      "Prix",
      "Occupation",
      "Date de vente",
      "Statut",
      "Mon plafond",
      "Favori",
    ]);
    // Le nom de la commune est l'en-tête de sa ligne.
    expect(screen.getByRole("rowheader").getAttribute("scope")).toBe("row");
    // Pas de photo, pas de carte.
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByTestId("sale-visual")).toBeNull();
    expect(screen.queryAllByRole("article")).toHaveLength(0);
  });

  it("n'a ni occupation ni plafond pour un visiteur ou l'offre Découverte", () => {
    for (const access of [
      { locked: true, analysisLocked: false },
      { locked: false, analysisLocked: true },
    ]) {
      renderTable([makeSale("sale-a", { occupancy_status: "libre" })], access);
      const headers = screen.getAllByRole("columnheader").map((th) => th.textContent);
      expect(headers).not.toContain("Occupation");
      expect(headers).not.toContain("Mon plafond");
      expect(screen.getByRole("table").textContent).not.toMatch(/libre/i);
      cleanup();
    }
  });

  it("donne l'occupation et le plafond enregistré des ventes suivies à l'abonné", async () => {
    testState.auth.current = { user: { id: "user-a" }, loading: false };
    testState.favoriteQuery.in.mockResolvedValue({ data: [{ sale_id: "sale-a" }], error: null });
    renderTable(
      [
        makeSale("sale-a", { occupancy_status: "libre" }),
        makeSale("sale-b", { occupancy_status: null }),
      ],
      {
        dossierBySaleId: new Map([
          ["sale-a", { statusLabel: "Analyse en cours", bidCeilingEur: 151_000 }],
        ]),
      },
    );
    const rows = within(screen.getAllByRole("rowgroup")[1]).getAllByRole("row");
    expect(rows[0].textContent).toContain("Libre");
    expect(rows[1].textContent).toContain("n.c.");
    // Le plafond s'écrit pour une vente suivie (cœur plein), un tiret pour les autres.
    await waitFor(() => expect(rows[0].textContent).toMatch(/151\s000\s€/));
    expect(within(rows[1]).getByText("Aucun plafond enregistré").className).toContain("sr-only");
  });

  it("affiche commune, département, type, surface, prix, date et statut de chaque annonce", () => {
    renderTable([makeSale("sale-a"), makeSale("sale-b", { city: "Lyon", department: "69" })]);

    const rows = within(screen.getAllByRole("rowgroup")[1]).getAllByRole("row");
    expect(rows).toHaveLength(2);
    const first = rows[0];
    expect(first.textContent).toContain("Bordeaux");
    expect(first.textContent).toContain("Gironde (33)");
    expect(first.textContent).toContain("Appartement");
    expect(first.textContent).toMatch(/60\s*m²/);
    expect(first.textContent).toContain(formatStartingPrice(90_000));
    expect(first.textContent).toContain("20 octobre 2099");
    expect(first.textContent).toContain("Vente au tribunal");
    expect(rows[1].textContent).toContain("Lyon");
    expect(rows[1].textContent).toContain("Rhône (69)");
  });

  it("renvoie chaque ligne vers sa fiche par le lien de la commune", () => {
    const onSelect = vi.fn();
    renderTable([makeSale("sale-a"), makeSale("sale-b")], {
      returnTo: "/sales?city=Bordeaux&view=table",
      onSelect,
    });

    const links = screen.getAllByRole("link", { name: /^Voir / });
    expect(links).toHaveLength(2);
    // Le HTML du serveur n'a pas de ?from= : l'origine s'ajoute dès que la personne approche le lien.
    expect(links[0].getAttribute("href")).toBe("/sales/sale-a");
    fireEvent.pointerEnter(links[0]);
    expect(links[0].getAttribute("href")).toBe(
      "/sales/sale-a?from=%2Fsales%3Fcity%3DBordeaux%26view%3Dtable",
    );
    expect(links[0].getAttribute("id")).toBe("sale-card-sale-a");
    links[1].addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(links[1]);
    expect(onSelect).toHaveBeenCalledWith("sale-b");
  });

  it("dit « Mise à prix » et « Audience » au tribunal", () => {
    renderTable([makeSale("sale-a")]);
    const row = screen.getAllByRole("row")[1];
    expect(row.textContent).toContain("Mise à prix");
    expect(row.textContent).not.toContain("Prix publié");
    expect(within(row).getByText("Audience")).toBeTruthy();
  });

  it("dit « Prix publié » sans « Audience » hors tribunal", () => {
    renderTable([
      makeSale("sale-notary", { sale_venue_type: "notary" }),
      makeSale("sale-state", { sale_venue_type: "state" }),
    ]);
    for (const row of screen.getAllByRole("row").slice(1)) {
      expect(row.textContent).toContain("Prix publié");
      expect(row.textContent).not.toContain("Mise à prix");
      expect(row.textContent).not.toContain("Audience");
    }
  });

  it("dit « Prix non publié » pour une cession domaniale sans prix, et rien de plus ailleurs", () => {
    renderTable([
      makeSale("sale-state-none", { sale_venue_type: "state", starting_price_eur: null }),
      makeSale("sale-state-zero", { sale_venue_type: "state", starting_price_eur: 0 }),
      makeSale("sale-state-priced", { sale_venue_type: "state", starting_price_eur: 80_000 }),
      makeSale("sale-notary-none", { sale_venue_type: "notary", starting_price_eur: null }),
      makeSale("sale-tribunal-none", { sale_venue_type: "tribunal", starting_price_eur: null }),
    ]);
    const [none, zero, priced, notary, tribunal] = screen.getAllByRole("row").slice(1);
    for (const row of [none, zero]) {
      expect(row.textContent).toContain("Prix non publié");
      // Pas d'intitulé « Prix publié » sous « Prix non publié » (même règle que la carte).
      expect(row.textContent).not.toContain("Prix publié");
      expect(row.textContent).not.toContain("Prix non communiqué");
    }
    expect(priced.textContent).not.toContain("Prix non publié");
    expect(priced.textContent).toMatch(/80\s000/);
    expect(priced.textContent).toContain("Prix publié");
    for (const row of [notary, tribunal]) {
      expect(row.textContent).toContain("Prix non communiqué");
      expect(row.textContent).not.toContain("Prix non publié");
    }
  });

  it("garde les mentions de la carte quand une valeur manque", () => {
    renderTable([
      makeSale("sale-a", {
        starting_price_eur: 0,
        app_surface_m2: null,
        city: null,
        sale_date: null,
        sale_venue_type: "notary",
      }),
    ]);
    const row = screen.getAllByRole("row")[1];
    expect(row.textContent).toContain(formatStartingPrice(0));
    expect(row.textContent).toContain("Surface n.c.");
    // Sans commune, le lieu est son département, nommé comme sur la carte.
    expect(row.textContent).toContain("Gironde (33)");
    expect(row.textContent).not.toContain("Localisation à préciser");
    expect(row.textContent).toContain("Date à confirmer");
  });

  it("n'affiche pas un champ bloqué par la relecture IA, comme la carte", () => {
    const sale = makeSale("sale-ai", { source_name: "AGRASC", source_url: "https://a.fr/1" });
    const projection: AiReviewProjectionReadModel = {
      auction_sale_id: sale.id,
      field_key: "property.property_type",
      review_state: "unresolved",
      citation_status: "not_required",
      is_publishable: false,
      source_name: "AGRASC",
      source_url: "https://a.fr/1",
    };
    renderTable([sale], {
      aiReviewBySaleId: { [sale.id]: [projection] },
      aiReviewStatus: "ready",
    });

    const row = screen.getAllByRole("row")[1];
    expect(within(row).getByText("Type de bien à confirmer")).toBeTruthy();
    expect(row.textContent).not.toContain("Appartement");
    // Le nom accessible du lien suit la règle du titre de carte, complété par le prix affiché.
    expect(within(row).getByRole("link").getAttribute("aria-label")).toMatch(
      /^Voir Type de bien à confirmer à Bordeaux, 90\s000\s€$/,
    );
  });

  it("applique les règles d'accès de la carte : mêmes lignes pour un visiteur", () => {
    const tribunal = makeSale("sale-t");
    // Une vente domaniale n'a pas de régime de frais : pas de déblocage promis. Une vente notariale
    // a le sien (bougie ou interactive) : le déblocage ouvre son plafond.
    const notary = makeSale("sale-n", { sale_venue_type: "state" });
    renderTable([tribunal, notary], { locked: true, analysisLocked: true });

    const [rowT, rowN] = screen.getAllByRole("row").slice(1);
    expect(rowT.textContent).toContain(FREE_ACCESS_LINE);
    expect(rowN.textContent).toContain("Fiche complète avec un compte gratuit");

    cleanup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        {[tribunal, notary].map((sale) => (
          <ListingCard
            key={sale.id}
            sale={sale}
            returnTo="/sales"
            locked
            analysisLocked
            active={false}
            onHover={vi.fn()}
            onSelect={vi.fn()}
          />
        ))}
      </QueryClientProvider>,
    );
    const [cardT, cardN] = screen.getAllByRole("article");
    expect(cardT.textContent).toContain(FREE_ACCESS_LINE);
    expect(cardN.textContent).toContain("Fiche complète avec un compte gratuit");
  });

  it("suit l'interrupteur par régime lu par la page serveur : pas de déblocage promis pour une vente notariale fermée", () => {
    const tribunal = makeSale("sale-t");
    const notarial = makeSale("sale-b", { sale_venue_type: "notary" });
    const access = { locked: true, analysisLocked: true };
    const closed = { open: ["tribunal"] as const, scopeNote: "" };

    // Sans fournisseur : tous les régimes définis sont ouverts.
    renderTable([tribunal, notarial], access);
    expect(screen.getAllByRole("row").slice(1)[1].textContent).toContain(FREE_ACCESS_LINE);
    cleanup();

    // Tableau, puis cartes, sous un interrupteur qui ne laisse que le tribunal.
    render(
      <FeeRegimesProvider value={closed}>
        <QueryClientProvider client={new QueryClient()}>
          <SearchResultsList
            sort="relevance"
            onSortChange={vi.fn()}
            sales={[tribunal, notarial]}
            returnTo="/sales"
            {...access}
            isLoading={false}
            error={null}
            selectedSaleId={null}
            hoveredSaleId={null}
            onHover={vi.fn()}
            onSelect={vi.fn()}
            comparedSaleIds={[]}
            comparisonDisabled={false}
            onToggleComparison={vi.fn()}
            view="table"
          />
        </QueryClientProvider>
      </FeeRegimesProvider>,
    );
    const [rowT, rowB] = screen.getAllByRole("row").slice(1);
    expect(rowT.textContent).toContain(FREE_ACCESS_LINE);
    expect(rowB.textContent).not.toContain(FREE_ACCESS_LINE);
    expect(rowB.textContent).toContain("Fiche complète avec un compte gratuit");
    cleanup();

    render(
      <FeeRegimesProvider value={closed}>
        <QueryClientProvider client={new QueryClient()}>
          <ListingCard
            sale={notarial}
            returnTo="/sales"
            locked
            analysisLocked
            active={false}
            onHover={vi.fn()}
            onSelect={vi.fn()}
          />
        </QueryClientProvider>
      </FeeRegimesProvider>,
    );
    const card = screen.getByRole("article");
    expect(card.textContent).not.toContain(FREE_ACCESS_LINE);
    expect(card.textContent).toContain("Fiche complète avec un compte gratuit");
  });

  it("ne montre ni statut d'occupation ni donnée réservée que la carte cache", () => {
    renderTable([makeSale("sale-a", { occupancy_status: "occupied", investment_score: 78 })], {
      locked: true,
      analysisLocked: true,
    });
    const text = screen.getByRole("table").textContent ?? "";
    expect(text).not.toMatch(/occup/i);
    expect(text).not.toContain("78");
  });

  it("choisit la ligne d'accès par un seul helper, partagé avec la carte", () => {
    const tribunal = makeSale("sale-t");
    const notary = makeSale("sale-n", { sale_venue_type: "state" });
    const notarial = makeSale("sale-b", { sale_venue_type: "notary" });
    const open = {
      locked: false,
      analysisLocked: false,
      unlocked: false,
      freeUnlockAvailable: true,
    };
    expect(listingAccessLine(tribunal, open)).toBe("Voir le détail");
    expect(listingAccessLine(notarial, { ...open, analysisLocked: true })).toBe(
      ACCOUNT_ACCESS_LINE,
    );
    expect(listingAccessLine(tribunal, { ...open, analysisLocked: true })).toBe(
      ACCOUNT_ACCESS_LINE,
    );
    expect(listingAccessLine(tribunal, { ...open, analysisLocked: true, unlocked: true })).toBe(
      "Voir le détail",
    );
    expect(listingAccessLine(notary, { ...open, analysisLocked: true })).toBe("Voir le détail");
    expect(listingAccessLine(notary, { ...open, locked: true })).toBe(
      "Fiche complète avec un compte gratuit",
    );
  });

  it("essai gratuit : le visiteur lit la ligne courte de l'essai, pour toutes les ventes", () => {
    const tribunal = makeSale("sale-t");
    const notary = makeSale("sale-n", { sale_venue_type: "notary" });
    const visitor = { locked: true, analysisLocked: true, unlocked: false, launchOffer: true };
    expect(listingAccessLine(tribunal, visitor)).toBe(LISTING_LAUNCH_OFFER_LINE);
    expect(listingAccessLine(notary, visitor)).toBe(LISTING_LAUNCH_OFFER_LINE);
    expect(LISTING_LAUNCH_OFFER_LINE).toBe("Inscription gratuite : 7 jours d’offre Analyse");
    // Le texte complet n'est pas répété sur chaque carte : il vit dans la bannière de la liste.
    expect(LISTING_LAUNCH_OFFER_LINE.length).toBeLessThan(70);
    // Hors offre, ou pour un compte connecté, la ligne habituelle ne change pas.
    expect(listingAccessLine(tribunal, { ...visitor, launchOffer: false })).toBe(FREE_ACCESS_LINE);
    expect(
      listingAccessLine(tribunal, {
        locked: false,
        analysisLocked: false,
        unlocked: false,
        launchOffer: true,
      }),
    ).toBe("Voir le détail");
  });

  it("marque les ventes débloquées d'un compte Découverte", async () => {
    testState.auth.current = { user: { id: "user-a" }, loading: false };
    testState.favoriteQuery.in.mockResolvedValue({ data: [], error: null });
    testState.unlocksOverview.mockResolvedValue({
      status: { remaining: 1 },
      sales: [{ id: "sale-b" }],
    });

    renderTable([makeSale("sale-a"), makeSale("sale-b")], { analysisLocked: true });

    expect(await screen.findAllByText("Débloquée")).toHaveLength(1);
    const [rowA, rowB] = screen.getAllByRole("row").slice(1);
    expect(rowB.textContent).toContain("Débloquée");
    expect(rowB.textContent).not.toContain(ACCOUNT_ACCESS_LINE);
    expect(rowA.textContent).toContain(ACCOUNT_ACCESS_LINE);
  });

  it.each([
    ["utilisé", { remaining: 0 }],
    ["utilisé, avec un crédit payé en réserve", { remaining: 0, credits: 1 }],
  ])("ne promet plus rien quand le déblocage du compte est %s", async (_case, status) => {
    testState.auth.current = { user: { id: "user-a" }, loading: false };
    testState.favoriteQuery.in.mockResolvedValue({ data: [], error: null });
    testState.unlocksOverview.mockResolvedValue({ status, sales: [{ id: "sale-b" }] });

    renderTable([makeSale("sale-a"), makeSale("sale-b")], { analysisLocked: true });

    // La pastille prouve que la réponse est affichée.
    await screen.findByText("Débloquée");
    expect(screen.getByRole("table").textContent).not.toMatch(/Gratuit|à débloquer|Voir le détail/);
  });

  it("ne promet rien tant que le déblocage du compte n'est pas lu, ni si sa lecture échoue", async () => {
    testState.auth.current = { user: { id: "user-a" }, loading: false };
    testState.favoriteQuery.in.mockResolvedValue({ data: [], error: null });
    let fail: (error: Error) => void = () => undefined;
    testState.unlocksOverview.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(tableList([makeSale("sale-a")], { analysisLocked: true }, client));

    await waitFor(() => expect(testState.unlocksOverview).toHaveBeenCalled());
    expect(screen.queryByText(ACCOUNT_ACCESS_LINE)).toBeNull();
    fail(new Error("indisponible"));
    await waitFor(() =>
      expect(client.getQueryState(queryKeys.saleUnlocksOverview("user-a"))?.status).toBe("error"),
    );
    expect(screen.queryByText(ACCOUNT_ACCESS_LINE)).toBeNull();
  });

  it("garde les favoris des cartes : une seule lecture, état par ligne, bascule", async () => {
    testState.auth.current = { user: { id: "user-a" }, loading: false };
    testState.favoriteQuery.in.mockResolvedValue({ data: [{ sale_id: "sale-a" }], error: null });

    renderTable([makeSale("sale-a"), makeSale("sale-b")]);

    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Retirer des favoris" })).toHaveLength(1),
    );
    expect(testState.favoriteQuery.in).toHaveBeenCalledTimes(1);
    expect(testState.favoriteQuery.in).toHaveBeenCalledWith("sale_id", ["sale-a", "sale-b"]);
    const [rowA, rowB] = screen.getAllByRole("row").slice(1);
    expect(
      within(rowA)
        .getByRole("button", { name: "Retirer des favoris" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(within(rowB).getByRole("button", { name: "Ajouter aux favoris" }));
    await waitFor(() =>
      expect(testState.addFavoriteSale).toHaveBeenCalledWith({ data: { saleId: "sale-b" } }),
    );
  });

  it("propose le cœur à un visiteur et l'envoie créer un compte", () => {
    renderTable([makeSale("sale-a")], { locked: true, analysisLocked: true });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter aux favoris" }));
    expect(testState.push).toHaveBeenCalledWith(expect.stringContaining("reason=favori"));
  });

  it("surligne la ligne survolée et prévient la carte au survol et au focus", () => {
    const onHover = vi.fn();
    renderTable([makeSale("sale-a"), makeSale("sale-b")], {
      hoveredSaleId: "sale-b",
      onHover,
    });
    const [rowA, rowB] = screen.getAllByRole("row").slice(1);
    expect(rowB.className).toContain("bg-surface-tint");
    expect(rowA.className).not.toContain("bg-surface-tint");
    fireEvent.mouseEnter(rowA);
    expect(onHover).toHaveBeenLastCalledWith("sale-a");
    fireEvent.mouseLeave(rowA);
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it("montre des lignes de chargement sans lien, puis rien quand il n'y a aucun résultat", () => {
    const { unmount } = renderTable([], { isLoading: true });
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(
      screen.getByRole("table").querySelectorAll('tbody tr[aria-hidden="true"]').length,
    ).toBeGreaterThan(0);
    unmount();

    renderTable([]);
    expect(screen.queryByRole("table")).toBeNull();
    // The empty state has a heading and a sentence that both say "aucune": target the heading.
    expect(screen.getByRole("heading", { name: "Aucune vente trouvée" })).toBeTruthy();
  });

  it("place l'encart partenaire après le tableau, une seule fois", () => {
    const sales = ["a", "b", "c", "d"].map((id) => makeSale(id));
    renderTable(sales, { sponsoredPlacement: <div data-testid="sponsored">Partenaire</div> });
    const placement = screen.getByTestId("sponsored");
    const table = screen.getByRole("table");
    expect(screen.getAllByTestId("sponsored")).toHaveLength(1);
    expect(
      table.compareDocumentPosition(placement) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(table).queryByTestId("sponsored")).toBeNull();
  });

  it("montre les points à vérifier en tableau : une icône au nom accessible, comme la pastille de la carte", () => {
    renderTable([
      makeSale("sale-gap", { app_surface_m2: null, occupancy_status: null }),
      makeSale("sale-ok", { occupancy_status: "libre" }),
    ]);

    const rows = within(screen.getAllByRole("rowgroup")[1]).getAllByRole("row");
    const flagged = within(rows[0]).getByRole("button", { name: "2 points à vérifier" });
    expect(flagged.textContent).toBe("");
    expect(within(rows[1]).queryByRole("button", { name: /à vérifier/ })).toBeNull();

    fireEvent.click(flagged);
    const note = within(rows[0]).getByRole("note");
    expect(note.textContent).toContain("Surface non communiquée dans l’annonce");
    expect(note.textContent).toContain("Occupation du bien à vérifier");
    expect(within(note).getByRole("link", { name: "Voir la fiche" }).getAttribute("href")).toBe(
      "/sales/sale-gap#points-a-verifier",
    );
  });

  it("ne compte pas l'occupation en tableau quand la ligne ne la montre pas", () => {
    renderTable([makeSale("sale-a", { occupancy_status: null })], { analysisLocked: true });
    expect(screen.queryByRole("button", { name: /à vérifier/ })).toBeNull();
  });

  it("garde les cartes quand la vue n'est pas « table »", () => {
    renderTable([makeSale("sale-a")], { view: "cards" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });
});

describe("vue « tableau » : repère « Pépite »", () => {
  it("met une icône avec son texte pour lecteur d'écran dans la colonne Statut, sur la ligne d'une pépite seulement", () => {
    renderTable([makeSale("sale-a"), makeSale("sale-b", { city: "Lyon" })], {
      pepiteSaleIds: new Set(["sale-b"]),
    });
    const rows = within(screen.getAllByRole("rowgroup")[1]).getAllByRole("row");
    expect(within(rows[0]).queryByRole("button", { name: "Pépite" })).toBeNull();
    const badge = within(rows[1]).getByRole("button", { name: "Pépite" });
    expect(badge.querySelector(".sr-only")?.textContent).toBe("Pépite");
    expect(badge.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    // Le nom accessible du lien de la ligne porte aussi le mot.
    expect(within(rows[1]).getByRole("link").getAttribute("aria-label")).toMatch(/, pépite$/);
    expect(within(rows[0]).getByRole("link").getAttribute("aria-label")).not.toMatch(/pépite/);
  });

  it("n'ajoute rien quand la liste est vide ou absente (mode shadow)", () => {
    renderTable([makeSale("sale-a")], { pepiteSaleIds: new Set() });
    expect(screen.queryByText("Pépite")).toBeNull();
  });
});

describe("vue « tableau » : en-têtes qui trient la recherche", () => {
  /** Le tableau sous le tri `sort` ; `rerender` le redonne sous un autre tri sans le remonter. */
  function renderSorted(sort: SearchSortKey, props: ListProps = {}) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onSortChange = vi.fn();
    const sales = [makeSale("sale-a"), makeSale("sale-b")];
    const tree = (nextSort: SearchSortKey, nextProps: ListProps) =>
      tableList(sales, { ...nextProps, sort: nextSort, onSortChange }, client);
    const view = render(tree(sort, props));
    return {
      onSortChange,
      rerender: (nextSort: SearchSortKey, nextProps: ListProps = props) =>
        view.rerender(tree(nextSort, nextProps)),
    };
  }
  const header = (name: string) =>
    screen.getAllByRole("columnheader").find((th) => th.textContent === name)!;
  const ariaSorts = () =>
    Object.fromEntries(
      screen
        .getAllByRole("columnheader")
        .filter((th) => th.hasAttribute("aria-sort"))
        .map((th) => [th.textContent, th.getAttribute("aria-sort")]),
    );

  it.each([
    ["relevance", { Surface: "none", Prix: "none", "Date de vente": "none" }],
    ["price_asc", { Surface: "none", Prix: "ascending", "Date de vente": "none" }],
    ["price_desc", { Surface: "none", Prix: "descending", "Date de vente": "none" }],
    ["sale_date_asc", { Surface: "none", Prix: "none", "Date de vente": "ascending" }],
    ["newest", { Surface: "none", Prix: "none", "Date de vente": "descending" }],
    ["sqft_desc", { Surface: "descending", Prix: "none", "Date de vente": "none" }],
    ["beds_desc", { Surface: "none", Prix: "none", "Date de vente": "none" }],
  ] as const)(
    "tri %s : aria-sort des trois colonnes triables, et d'elles seules",
    (sort, expected) => {
      renderSorted(sort);
      expect(ariaSorts()).toEqual(expected);
      // Les autres en-têtes ne trient pas : ni bouton ni aria-sort.
      for (const name of ["Commune", "Type de bien", "Occupation", "Statut", "Mon plafond"]) {
        expect(within(header(name)).queryByRole("button")).toBeNull();
      }
    },
  );

  it("nomme chaque bouton par sa colonne et ce que fera le clic, avec une flèche décorative", () => {
    renderSorted("price_asc");
    expect(within(header("Prix")).getByRole("button").getAttribute("aria-label")).toBe(
      "Prix, trier par ordre décroissant",
    );
    expect(screen.getByRole("button", { name: "Date de vente, trier par ordre croissant" })).toBe(
      within(header("Date de vente")).getByRole("button"),
    );
    const surface = screen.getByRole("button", { name: "Surface, trier par ordre décroissant" });
    expect(surface.getAttribute("type")).toBe("button");
    expect(surface.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it.each([
    ["Prix", "relevance", "price_asc"],
    ["Prix", "price_asc", "price_desc"],
    ["Prix", "price_desc", "price_asc"],
    ["Date de vente", "relevance", "sale_date_asc"],
    ["Date de vente", "sale_date_asc", "newest"],
    ["Date de vente", "newest", "sale_date_asc"],
    ["Surface", "price_asc", "sqft_desc"],
    ["Surface", "sqft_desc", "relevance"],
  ] as const)("clic sur « %s » sous le tri %s : demande le tri %s", (name, sort, next) => {
    const { onSortChange } = renderSorted(sort);
    fireEvent.click(within(header(name)).getByRole("button"));
    expect(onSortChange).toHaveBeenCalledExactlyOnceWith(next);
  });

  it("le visiteur et l'offre Découverte ont les mêmes en-têtes triables", () => {
    for (const access of [
      { locked: true, analysisLocked: false },
      { locked: false, analysisLocked: true },
    ]) {
      const { onSortChange } = renderSorted("relevance", access);
      expect(ariaSorts()).toEqual({ Surface: "none", Prix: "none", "Date de vente": "none" });
      fireEvent.click(screen.getByRole("button", { name: "Prix, trier par ordre croissant" }));
      expect(onSortChange).toHaveBeenCalledWith("price_asc");
      cleanup();
    }
  });

  it("garde le focus sur le bouton pendant le rechargement, puis avec les nouvelles lignes", () => {
    const { rerender } = renderSorted("relevance");
    const price = screen.getByRole("button", { name: "Prix, trier par ordre croissant" });
    price.focus();
    fireEvent.click(price);

    // Le squelette remplace les lignes, pas l'en-tête.
    rerender("price_asc", { isLoading: true });
    expect(
      screen
        .getAllByRole("row")
        .slice(1)
        .every((row) => !row.querySelector("a")),
    ).toBe(true);
    expect(document.activeElement).toBe(price);
    rerender("price_asc", { isLoading: false });
    expect(document.activeElement).toBe(price);
    expect(price.getAttribute("aria-label")).toBe("Prix, trier par ordre décroissant");
    expect(header("Prix").getAttribute("aria-sort")).toBe("ascending");
  });

  it("annonce le seul tri choisi par un clic sur un en-tête, jamais un tri qui change sans geste", () => {
    const { rerender, onSortChange } = renderSorted("sqft_desc");
    const status = within(
      screen.getByRole("region", { name: "Résultats sous forme de tableau" }),
    ).getByRole("status");
    expect(status.textContent).toBe("");
    // Tri affiché qui change de lui-même (adresse géocodée, droits connus) ou par le menu « Tri ».
    rerender("sale_date_asc");
    expect(status.textContent).toBe("");

    fireEvent.click(within(header("Surface")).getByRole("button"));
    expect(onSortChange).toHaveBeenCalledWith("sqft_desc");
    expect(status.textContent).toBe("Tri : Surface");
    rerender("sqft_desc", { isLoading: true });
    fireEvent.click(within(header("Surface")).getByRole("button"));
    expect(status.textContent).toBe("Tri : Mieux renseignées d’abord");
  });
});
