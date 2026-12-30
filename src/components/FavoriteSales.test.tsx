// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { FavoriteSalesResponse } from "@/lib/favorites";
import { ACCOUNT_ACCESS_LINE } from "@/lib/sale-unlock-account-texts";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import { FavoriteSales } from "./FavoriteSales";

const mocks = vi.hoisted(() => ({
  fetchFavoriteSales: vi.fn(),
  fetchSaleChangeEvents: vi.fn(),
  checkoutOpen: vi.fn(),
  fetchSalesAiReviewProjections: vi.fn(),
  fetchSaleUnlocksOverview: vi.fn(),
  fetchFollowedSaleSnapshots: vi.fn(),
  deleteFollowedSaleSnapshot: vi.fn(),
  addFavoriteSale: vi.fn(),
  removeFavoriteSale: vi.fn(),
  fetchFavoriteDossier: vi.fn(),
  saveFavoriteDossier: vi.fn(),
  downloadCalendar: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "user-1" }, loading: false }),
}));

vi.mock("@/lib/client-api", () => ({
  fetchFavoriteSales: mocks.fetchFavoriteSales,
  fetchSaleChangeEvents: mocks.fetchSaleChangeEvents,
  fetchSalesAiReviewProjections: mocks.fetchSalesAiReviewProjections,
  fetchSaleUnlocksOverview: mocks.fetchSaleUnlocksOverview,
  fetchFollowedSaleSnapshots: mocks.fetchFollowedSaleSnapshots,
  deleteFollowedSaleSnapshot: mocks.deleteFollowedSaleSnapshot,
  addFavoriteSale: mocks.addFavoriteSale,
  removeFavoriteSale: mocks.removeFavoriteSale,
  fetchFavoriteDossier: mocks.fetchFavoriteDossier,
  saveFavoriteDossier: mocks.saveFavoriteDossier,
  downloadFollowedCalendar: mocks.downloadCalendar,
}));
vi.mock("@/hooks/use-analysis-checkout-open", () => ({
  useAnalysisCheckoutOpen: () => mocks.checkoutOpen(),
}));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/hooks/use-viewed-sales", () => ({ useViewedSales: () => ({ isViewed: () => false }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

// « Mon démarrage » a son propre test (MonDemarrage.test.tsx) ; ici on vérifie seulement sa place.
vi.mock("./MonDemarrage", () => ({ MonDemarrage: () => <div data-testid="mon-demarrage-stub" /> }));

vi.mock("./FavoriteButton", () => ({
  FavoriteButton: ({ saleId }: { saleId: string }) => <button>Retirer {saleId}</button>,
}));

/** « Mon dossier » lu avant le retrait : vide par défaut. */
function dossierResponse(overrides: Record<string, unknown> = {}) {
  return {
    dossier: {
      saleId: "sale-1",
      followed: true,
      personalStatus: null,
      personalStatusUpdatedAt: null,
      bidCeilingEur: null,
      bidCeilingSavedAt: null,
      ...overrides,
    },
  };
}

beforeEach(() => {
  mocks.fetchFollowedSaleSnapshots.mockResolvedValue({ snapshots: [] });
  mocks.fetchSaleUnlocksOverview.mockResolvedValue({ status: {}, sales: [] });
  mocks.fetchFavoriteDossier.mockResolvedValue(dossierResponse());
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

function favoritesResponse(): FavoriteSalesResponse {
  return {
    favorites: [
      {
        id: "favorite-1",
        saleId: "sale-1",
        favoritedAt: "2026-09-01T10:00:00.000Z",
        sale: { ...EXAMPLE_SALE, id: "sale-1" },
        personalStatus: null,
        bidCeilingEur: null,
        bidCeilingSavedAt: null,
      },
    ],
    keptSales: [],
    unavailableSaleIds: [],
    withdrawnSales: [],
    summary: {
      total: 1,
      upcomingAudiences: 1,
      nextAudienceAt: "2026-10-15T09:30:00.000Z",
      totalStartingPriceEur: 92_000,
      averageStartingPriceEur: 92_000,
      averageInvestmentScore: 78,
      departments: [{ department: "Gironde", count: 1, totalStartingPriceEur: 92_000 }],
    },
    plan: {
      code: "analyse",
      label: "Analyse",
      feature: "included",
      limit: null,
    },
  } as FavoriteSalesResponse;
}

/** Les cartes : l'onglet « Mes favoris », quand le planning s'est ouvert d'abord. */
async function openFavorites() {
  fireEvent.click(await screen.findByRole("tab", { name: "Mes favoris" }));
}

function blockedProjection(
  fieldKey: AiReviewProjectionReadModel["field_key"],
): AiReviewProjectionReadModel {
  return {
    auction_sale_id: "sale-1",
    field_key: fieldKey,
    review_state: "unresolved",
    citation_status: "not_required",
    is_publishable: false,
    source_name: "AGRASC",
    source_url: "https://agrasc.gouv.fr/vente/1",
  };
}

/** Ouverture passée des offres d'une vente reportée. */
const OPENED = "2026-01-12T08:30:00Z";

describe("FavoriteSales", () => {
  it("masks blocked city, price and date values in the client workspace", async () => {
    mocks.fetchFavoriteSales.mockResolvedValue(favoritesResponse());
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({
      projections: [
        blockedProjection("property.city"),
        blockedProjection("sale.starting_price_eur"),
        blockedProjection("sale.sale_date"),
      ],
    });

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FavoriteSales />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Localisation à préciser")).toBeTruthy();
    expect(screen.getAllByText("À confirmer").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("heading", { level: 3 }).textContent).not.toContain("Bordeaux");
    expect(screen.queryByText(/92\s?000/)).toBeNull();
    expect(screen.queryByText(/15 octobre 2026/)).toBeNull();
    expect(mocks.fetchSalesAiReviewProjections).toHaveBeenCalledWith(["sale-1"]);
  });

  it("réutilise la carte du catalogue et propose Annuler après le retrait d'un favori", async () => {
    mocks.fetchFavoriteSales.mockResolvedValue(favoritesResponse());
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.removeFavoriteSale.mockResolvedValue({ ok: true, removed: true, dossier: null });
    mocks.addFavoriteSale.mockResolvedValue({ favorite: null, created: true });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FavoriteSales />
      </QueryClientProvider>,
    );

    await screen.findByRole("heading", { name: "Appartement de 68 m² à Bordeaux" });
    expect(screen.getByText("mise à prix")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retirer des favoris" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    const [message, options] = mocks.toast.mock.calls[0];
    expect(message).toBe("Vente retirée des favoris");
    expect(options.duration).toBe(5000);
    expect(options.action.label).toBe("Annuler");
    options.action.onClick();
    await waitFor(() =>
      expect(mocks.addFavoriteSale).toHaveBeenCalledWith({ data: { saleId: "sale-1" } }),
    );
    // Le cœur de la fiche relira l'état du favori revenu, au lieu de garder celui du retrait.
    const heart = ["favorite-status", "user-1", "sale-1"];
    await waitFor(() => expect(client.getQueryState(heart)?.isInvalidated).toBe(true));
  });

  function renderFavorites() {
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FavoriteSales />
      </QueryClientProvider>,
    );
  }

  it("ne retire pas le favori quand on garde un dossier non vide, et ne touche à rien", async () => {
    mocks.fetchFavoriteSales.mockResolvedValue(favoritesResponse());
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchFavoriteDossier.mockResolvedValue(
      dossierResponse({ personalStatus: "bidding", bidCeilingEur: 185_000 }),
    );
    renderFavorites();

    await screen.findByRole("heading", { name: "Appartement de 68 m² à Bordeaux" });
    fireEvent.click(screen.getByRole("button", { name: "Retirer des favoris" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Je prépare mon enchère");
    expect(dialog.textContent).toMatch(/185\s000/);
    fireEvent.click(screen.getByRole("button", { name: "Garder en favori" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.removeFavoriteSale).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("confirme le retrait d'un dossier non vide, puis « Annuler » rétablit statut et plafond", async () => {
    mocks.fetchFavoriteSales.mockResolvedValue(favoritesResponse());
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchFavoriteDossier.mockResolvedValue(
      dossierResponse({ personalStatus: "bidding", bidCeilingEur: 185_000 }),
    );
    mocks.removeFavoriteSale.mockResolvedValue({
      ok: true,
      removed: true,
      dossier: { personalStatus: "bidding", bidCeilingEur: 185_000 },
    });
    mocks.addFavoriteSale.mockResolvedValue({ favorite: null, created: true });
    mocks.saveFavoriteDossier.mockResolvedValue(
      dossierResponse({ personalStatus: "bidding", bidCeilingEur: 185_000 }),
    );
    renderFavorites();

    await screen.findByRole("heading", { name: "Appartement de 68 m² à Bordeaux" });
    fireEvent.click(screen.getByRole("button", { name: "Retirer des favoris" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retirer et effacer mon dossier" }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(mocks.removeFavoriteSale).toHaveBeenCalledWith({ saleId: "sale-1" });
    const [, options] = mocks.toast.mock.calls[0];
    expect(options.description).toContain("statut");
    options.action.onClick();
    await waitFor(() =>
      expect(mocks.saveFavoriteDossier).toHaveBeenCalledWith({
        data: { saleId: "sale-1", personalStatus: "bidding", bidCeilingEur: 185_000 },
      }),
    );
    expect(mocks.addFavoriteSale).toHaveBeenCalledWith({ data: { saleId: "sale-1" } });
  });

  it("nomme la surface et les étapes que « Annuler » rétablit, et laisse le temps de le lire", async () => {
    const steps = { visite: true, pieces: false, avocat: true, garantie: false };
    const dossier = { personalStatus: null, bidCeilingEur: null, userSurfaceM2: 54.5 };
    mocks.fetchFavoriteSales.mockResolvedValue(favoritesResponse());
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchFavoriteDossier.mockResolvedValue(
      dossierResponse({ ...dossier, preparationSteps: steps }),
    );
    mocks.removeFavoriteSale.mockResolvedValue({
      ok: true,
      removed: true,
      dossier: { ...dossier, preparationSteps: steps },
    });
    mocks.addFavoriteSale.mockResolvedValue({ favorite: null, created: true });
    mocks.saveFavoriteDossier.mockResolvedValue(dossierResponse());
    renderFavorites();

    await screen.findByRole("heading", { name: "Appartement de 68 m² à Bordeaux" });
    fireEvent.click(screen.getByRole("button", { name: "Retirer des favoris" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retirer et effacer mon dossier" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    const [, options] = mocks.toast.mock.calls[0];
    expect(options.description).toBe(
      "« Annuler » rétablit aussi votre surface saisie de 54,5 m² et vos 2 étapes de préparation cochées.",
    );
    expect(options.duration).toBe(10_000);
    options.action.onClick();
    await waitFor(() =>
      expect(mocks.saveFavoriteDossier).toHaveBeenCalledWith({
        data: { saleId: "sale-1", userSurfaceM2: 54.5, preparationSteps: steps },
      }),
    );
  });

  it("n'écrit aucun dossier à l'annulation quand il n'y en avait pas", async () => {
    mocks.fetchFavoriteSales.mockResolvedValue(favoritesResponse());
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.removeFavoriteSale.mockResolvedValue({
      ok: true,
      removed: true,
      dossier: { personalStatus: null, bidCeilingEur: null },
    });
    mocks.addFavoriteSale.mockResolvedValue({ favorite: null, created: true });
    renderFavorites();

    await screen.findByRole("heading", { name: "Appartement de 68 m² à Bordeaux" });
    fireEvent.click(screen.getByRole("button", { name: "Retirer des favoris" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    mocks.toast.mock.calls[0][1].action.onClick();
    await waitFor(() => expect(mocks.addFavoriteSale).toHaveBeenCalled());
    expect(mocks.saveFavoriteDossier).not.toHaveBeenCalled();
  });

  it("dit que le favori est revenu sans son dossier quand le rétablissement échoue", async () => {
    mocks.fetchFavoriteSales.mockResolvedValue(favoritesResponse());
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchFavoriteDossier.mockResolvedValue(dossierResponse({ bidCeilingEur: 90_000 }));
    mocks.removeFavoriteSale.mockResolvedValue({
      ok: true,
      removed: true,
      dossier: { personalStatus: null, bidCeilingEur: 90_000 },
    });
    mocks.addFavoriteSale.mockResolvedValue({ favorite: null, created: true });
    mocks.saveFavoriteDossier.mockRejectedValue(new Error("boom"));
    renderFavorites();

    await screen.findByRole("heading", { name: "Appartement de 68 m² à Bordeaux" });
    fireEvent.click(screen.getByRole("button", { name: "Retirer des favoris" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retirer et effacer mon dossier" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    mocks.toast.mock.calls[0][1].action.onClick();
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalled());
    expect(mocks.toast.error.mock.calls[0][0]).toContain("favori est rétabli");
  });

  it("propose un état vide qui renvoie vers le catalogue", async () => {
    mocks.fetchFavoriteSales.mockResolvedValue({
      ...favoritesResponse(),
      favorites: [],
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FavoriteSales />
      </QueryClientProvider>,
    );
    await screen.findByText("Aucun favori pour le moment");
    expect(screen.getByRole("link", { name: "Voir les ventes" }).getAttribute("href")).toBe(
      "/sales",
    );
  });
});

describe("FavoriteSales : Mon dossier (point 68)", () => {
  function renderPage() {
    return render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FavoriteSales />
      </QueryClientProvider>,
    );
  }

  it("affiche le statut et le plafond enregistrés sous la carte du favori", async () => {
    const response = favoritesResponse();
    response.favorites[0] = {
      ...response.favorites[0],
      personalStatus: "bidding",
      bidCeilingEur: 185_000,
      bidCeilingSavedAt: "2026-10-10T08:00:00.000Z",
    };
    mocks.fetchFavoriteSales.mockResolvedValue(response);
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchSaleChangeEvents.mockResolvedValue({ events: [] });
    renderPage();

    await screen.findByRole("heading", { name: "Appartement de 68 m² à Bordeaux" });
    expect(screen.getByText("Je prépare mon enchère")).toBeTruthy();
    expect(screen.getByText(/185\s000\s€/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Modifier sur la fiche" }).getAttribute("href")).toBe(
      "/sales/sale-1",
    );
  });

  it("ne montre ni statut ni montant quand rien n'est noté, seulement de quoi le noter", async () => {
    mocks.fetchFavoriteSales.mockResolvedValue(favoritesResponse());
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchSaleChangeEvents.mockResolvedValue({ events: [] });
    renderPage();

    await screen.findByRole("heading", { name: "Appartement de 68 m² à Bordeaux" });
    expect(screen.getByRole("link", { name: "Noter mon statut sur la fiche" })).toBeTruthy();
    expect(screen.queryByText(/Mon statut :|Mon plafond :/)).toBeNull();
  });
});

describe("FavoriteSales : changements des ventes suivies", () => {
  function renderPage() {
    return render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FavoriteSales />
      </QueryClientProvider>,
    );
  }

  function changeEvent(overrides: Record<string, unknown> = {}) {
    return {
      id: "event-1",
      saleId: "sale-1",
      watchKind: "favorite",
      watchId: "watch-1",
      eventKind: "price_changed",
      severity: "important",
      fingerprint: "price_changed:startingPriceEur:120000:100000",
      summaryLabel: "Mise à prix abaissée",
      changeSummary: { field: "startingPriceEur", previousValue: 120000, currentValue: 100000 },
      detectedAt: "2026-10-14T06:45:00.000Z",
      readAt: null,
      dismissedAt: null,
      ...overrides,
    };
  }

  function setup(events: unknown[] = []) {
    // Only the clock is faked: the changes of the last 30 days are relative to "now".
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-15T10:00:00Z") });
    mocks.checkoutOpen.mockReturnValue(true);
    mocks.fetchFavoriteSales.mockResolvedValue(favoritesResponse());
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchSaleChangeEvents.mockResolvedValue({ events });
  }

  it("liste les changements récents des ventes suivies, avec leur date de détection", async () => {
    setup([
      changeEvent(),
      // Même changement enregistré pour une alerte : listé une seule fois.
      changeEvent({ id: "event-2", watchKind: "alert_match", watchId: "watch-2" }),
      changeEvent({
        id: "event-3",
        eventKind: "status_changed",
        fingerprint: "status_changed:status:upcoming:postponed",
        changeSummary: { field: "status", previousValue: "upcoming", currentValue: "postponed" },
        detectedAt: "2026-10-12T06:45:00.000Z",
      }),
      // Une vente qui n'est pas dans les favoris, et un score : ni l'un ni l'autre ne s'affichent.
      changeEvent({ id: "event-4", saleId: "sale-9", fingerprint: "autre" }),
      changeEvent({ id: "event-5", eventKind: "score_changed", fingerprint: "score" }),
    ]);

    renderPage();

    expect(await screen.findByRole("heading", { name: "Changements récents" })).toBeTruthy();
    expect(await screen.findByText("Mise à prix abaissée")).toBeTruthy();
    expect(screen.getAllByText("Mise à prix abaissée")).toHaveLength(1);
    expect(screen.getByText(/120\s000\s€ → 100\s000\s€/)).toBeTruthy();
    expect(screen.getByText("Détecté le 14 octobre 2026")).toBeTruthy();
    expect(screen.getByText("Vente reportée")).toBeTruthy();
    expect(screen.getByText("Nouvelle date à confirmer.")).toBeTruthy();
    expect(screen.getByText("Détecté le 12 octobre 2026")).toBeTruthy();
    expect(screen.queryByText(/Score/)).toBeNull();
    expect(
      screen.getAllByRole("link", { name: "Appartement à Bordeaux" })[0].getAttribute("href"),
    ).toBe("/sales/sale-1");
    expect(
      screen.getByText(/Vérifiez toute date ou tout montant auprès de l’avocat poursuivant/),
    ).toBeTruthy();
    expect(mocks.fetchSaleChangeEvents).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["un seul jour", "2099-03-12T08:30:00Z", undefined, "Nouvelle date : 12 mars 2099."],
    ["offres en cours", OPENED, "2099-03-20T11:00:00Z", "Nouvelle date : clôture le 20 mars 2099."],
    ["offres closes", OPENED, "2026-01-20T11:00:00Z", "Nouvelle date à confirmer."],
  ])("donne l'échéance d'une vente suivie reportée : %s", async (_, newDate, closes_at, text) => {
    setup([
      changeEvent({
        eventKind: "status_changed",
        changeSummary: { field: "status", previousValue: "upcoming", currentValue: "postponed" },
      }),
    ]);
    const response = favoritesResponse();
    response.favorites[0].sale = {
      ...response.favorites[0].sale,
      status: "postponed",
      sale_date: newDate,
      postponed_new_date: newDate,
      sale_venue_type: "notary",
      sale_procedure: closes_at ? { sale_window: { opens_at: newDate, closes_at } } : null,
    };
    mocks.fetchFavoriteSales.mockResolvedValue(response);
    renderPage();
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it("indique l'absence de changement", async () => {
    setup([]);
    renderPage();
    const body = await screen.findByText(
      /Aucun changement détecté sur vos favoris ces 30 derniers jours/,
    );
    expect(body.textContent).toContain("dans les annonces que nous collectons");
    expect(body.textContent).toContain("n’est pas une garantie");
    expect(body.textContent).toContain("auprès de l’avocat poursuivant avant de vous déplacer");
    expect(document.body.textContent).not.toContain("dès qu’il est détecté");
  });

  it("annonce le chargement", async () => {
    setup();
    mocks.fetchSaleChangeEvents.mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(await screen.findByText("Chargement des changements de vos ventes…")).toBeTruthy();
  });

  it("propose de réessayer quand les changements ne se chargent pas", async () => {
    setup();
    mocks.fetchSaleChangeEvents
      .mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }))
      .mockResolvedValueOnce({ events: [changeEvent()] });
    renderPage();

    expect(
      await screen.findByText("Impossible de charger les changements pour le moment."),
    ).toBeTruthy();
    // Les favoris restent affichés malgré l'erreur.
    expect(screen.getByRole("heading", { name: "Appartement de 68 m² à Bordeaux" })).toBeTruthy();
    const retry = screen.getAllByRole("button", { name: "Réessayer" });
    fireEvent.click(retry[retry.length - 1]);

    expect(await screen.findByText("Mise à prix abaissée")).toBeTruthy();
    expect(mocks.fetchSaleChangeEvents).toHaveBeenCalledTimes(2);
  });

  it("masque les montants et les dates retenus par la vérification de la fiche", async () => {
    setup([changeEvent()]);
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({
      projections: [blockedProjection("sale.starting_price_eur")],
    });
    renderPage();

    expect(await screen.findByText("Montants à confirmer.")).toBeTruthy();
    expect(screen.queryByText(/120\s000/)).toBeNull();
  });

  it("n'affiche qu'un aperçu verrouillé en offre Découverte et n'appelle pas l'API", async () => {
    setup([changeEvent()]);
    mocks.fetchFavoriteSales.mockResolvedValue({
      ...favoritesResponse(),
      plan: { code: "decouverte", label: "Découverte", feature: "limited", limit: 3 },
    });
    renderPage();

    expect(await screen.findByText("Suivez les changements de vos ventes")).toBeTruthy();
    expect(screen.getByText(/Avec l’offre Analyse/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Découvrir l’offre Analyse" }).getAttribute("href"),
    ).toBe("/offres");
    expect(screen.queryByText("Changements récents")).toBeNull();
    expect(screen.queryByText("Mise à prix abaissée")).toBeNull();
    expect(mocks.fetchSaleChangeEvents).not.toHaveBeenCalled();
  });

  it("affiche les favoris d'abord, puis une ligne compacte pour le suivi non inclus", async () => {
    setup();
    mocks.fetchFavoriteSales.mockResolvedValue({
      ...favoritesResponse(),
      plan: { code: "decouverte", label: "Découverte", feature: "limited", limit: 3 },
    });
    renderPage();
    await openFavorites();

    const line = await screen.findByRole("region", {
      name: "Suivez les changements de vos ventes",
    });
    const card = screen.getByRole("heading", { name: "Appartement de 68 m² à Bordeaux" });
    // La carte du favori précède la ligne d'offre dans la page.
    expect(card.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Une ligne : ni aperçu flouté, ni libellés de substitution.
    expect(line.querySelector(".blur-\\[5px\\]")).toBeNull();
    expect(screen.queryByText("Date modifiée")).toBeNull();
    expect(line.querySelectorAll("a")).toHaveLength(1);
  });

  it("affiche aussi les favoris avant les changements récents d'un compte Analyse", async () => {
    setup([changeEvent()]);
    renderPage();
    await openFavorites();

    const changes = await screen.findByRole("heading", { name: "Changements récents" });
    const card = screen.getByRole("heading", { name: "Appartement de 68 m² à Bordeaux" });
    expect(card.compareDocumentPosition(changes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("ne promet ni essai ni souscription quand l'offre Analyse n'est pas ouverte", async () => {
    setup();
    mocks.checkoutOpen.mockReturnValue(false);
    mocks.fetchFavoriteSales.mockResolvedValue({
      ...favoritesResponse(),
      plan: { code: "decouverte", label: "Découverte", feature: "limited", limit: 3 },
    });
    renderPage();

    expect(await screen.findByText("Suivez les changements de vos ventes")).toBeTruthy();
    expect(
      screen.getByText("L’offre Analyse n’est pas encore ouverte à la souscription."),
    ).toBeTruthy();
    expect(screen.queryByText(/essai/i)).toBeNull();
  });

  it("revient à l'aperçu verrouillé quand l'API refuse le droit", async () => {
    setup();
    mocks.fetchSaleChangeEvents.mockRejectedValue(
      Object.assign(new Error("Réservé"), { status: 403 }),
    );
    renderPage();

    expect(await screen.findByText("Suivez les changements de vos ventes")).toBeTruthy();
    expect(screen.queryByText("Impossible de charger les changements pour le moment.")).toBeNull();
    expect(mocks.fetchSaleChangeEvents).toHaveBeenCalledTimes(1);
  });

  it("place « Ventes passées » au-dessus de « Annonces retirées du catalogue »", async () => {
    setup();
    mocks.fetchFavoriteSales.mockResolvedValue({
      ...favoritesResponse(),
      unavailableSaleIds: ["gone-1"],
    });
    mocks.fetchFollowedSaleSnapshots.mockResolvedValue({
      snapshots: [
        {
          id: "snap-1",
          saleId: "sale-9",
          capturedAt: "2026-10-14T12:05:00.000Z",
          expiresAt: "2027-04-14T12:05:00.000Z",
          title: "Maison de ville",
          city: "Bordeaux",
          department: "33",
          postalCode: "33000",
          propertyType: "house",
          tribunalName: null,
          startingPriceEur: 100_000,
          saleDate: "2026-10-14T12:00:00.000Z",
          lawyerName: null,
          sourceName: null,
          result: { status: "unknown", priceEur: null, priceSource: null, priceWithheld: false },
          personalStatus: null,
          bidCeilingEur: null,
          surenchere: { kind: "not_applicable" },
        },
      ],
    });
    renderPage();

    const past = await screen.findByRole("heading", { name: "Ventes passées" });
    const removed = await screen.findByRole("heading", {
      name: "Annonces retirées du catalogue",
    });
    expect(past.compareDocumentPosition(removed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("nomme la vente retirée que le serveur explique, dans sa carte et dans les changements", async () => {
    setup([
      changeEvent({
        saleId: "gone-1",
        eventKind: "status_changed",
        changeSummary: { field: "status", previousValue: "upcoming", currentValue: "cancelled" },
      }),
      changeEvent({ id: "event-2", saleId: "gone-2", eventKind: "status_changed" }),
    ]);
    mocks.fetchFavoriteSales.mockResolvedValue({
      ...favoritesResponse(),
      favorites: [],
      unavailableSaleIds: ["gone-1", "gone-2"],
      withdrawnSales: [
        {
          saleId: "gone-1",
          heading: "Maison de 90 m² à Bordeaux",
          propertyType: "house",
          city: "Bordeaux",
          startingPriceEur: 80_000,
          saleDate: "2026-11-12T10:00:00+01:00",
          outcome: "cancelled",
        },
      ],
    });
    renderPage();

    const removed = (
      await screen.findByRole("heading", { name: "Annonces retirées du catalogue" })
    ).closest("section")!;
    const [named, unnamed] = within(removed).getAllByRole("listitem");
    expect(within(named).getByRole("heading", { name: "Maison de 90 m² à Bordeaux" })).toBeTruthy();
    expect(named.textContent!.replace(/\s/g, " ")).toContain(
      "Date annoncée : 12 novembre 2026 · Mise à prix : 80 000 €" +
        "Vente annulée. L’annonce l’indique. À vérifier auprès de l’organisateur de la vente.",
    );
    // Un montant ne passe jamais à la ligne sans son libellé.
    expect(named.textContent).toMatch(/Mise\u00a0à\u00a0prix\u00a0:\u00a080\S*\s000\s€/);
    expect(unnamed.textContent).toBe("Annonce retirée du catalogueRetirer gone-2");

    const changes = (await screen.findByRole("heading", { name: "Changements récents" })).closest(
      "section",
    )!;
    const listed = await within(changes).findAllByRole("listitem");
    expect(listed).toHaveLength(1);
    expect(listed[0].textContent).toContain("Vente annulée");
    expect(listed[0].textContent).toContain("Maison de 90 m² à Bordeaux");
    expect(within(listed[0]).queryByRole("link")).toBeNull();
  });

  describe("ventes gardées après leur date", () => {
    const keptSale = {
      saleId: "kept-past",
      postponed: false,
      city: "Montclair",
      department: "31",
      propertyType: "apartment",
      surfaceM2: 60,
      tribunalName: null,
      startingPriceEur: 64_000,
      saleDate: "2026-10-01T12:00:00.000Z",
      lawyerName: null,
      bidCeilingEur: null,
    };
    const postponedSale = {
      ...keptSale,
      saleId: "kept-postponed",
      postponed: true,
      propertyType: "house",
      surfaceM2: null,
      bidCeilingEur: 120_000,
    };

    function serveKept(overrides: Partial<FavoriteSalesResponse>) {
      setup();
      mocks.fetchFavoriteSales.mockResolvedValue({
        ...favoritesResponse(),
        plan: { code: "decouverte", label: "Découverte", feature: "limited", limit: 10 },
        keptSales: [keptSale, postponedSale],
        ...overrides,
      });
    }

    it("nomme la vente à la date passée dans « Ventes passées », sans instantané ni place prise", async () => {
      serveKept({ unavailableSaleIds: ["gone-1"] });
      renderPage();

      const past = (await screen.findByRole("heading", { name: "Ventes passées" })).closest(
        "section",
      )!;
      expect(
        within(past).getByRole("heading", { name: "Appartement de 60 m² à Montclair" }),
      ).toBeTruthy();
      expect(within(past).getByText("Date de vente passée · résultat à confirmer")).toBeTruthy();
      expect(within(past).getByRole("button", { name: "Retirer kept-past" })).toBeTruthy();
      expect(within(past).queryByText("Maison à Montclair")).toBeNull();

      const removed = screen
        .getByRole("heading", { name: "Annonces retirées du catalogue" })
        .closest("section")!;
      expect(within(removed).getAllByRole("listitem")).toHaveLength(1);
      expect(within(removed).getByText(/2 favoris sur 10/)).toBeTruthy();
    });

    it("dit la vente reportée dans les deux onglets, avec son nom et sans son ancienne date", async () => {
      serveKept({ favorites: [] });
      renderPage();

      const shown = async (tab: string) => {
        fireEvent.click(await screen.findByRole("tab", { name: tab }));
        const heading = await screen.findByRole("heading", { name: "Maison à Montclair" });
        const card = heading.closest("article")!;
        expect(within(card).getByText("Vente reportée · nouvelle date à confirmer")).toBeTruthy();
        expect(within(card).getByText("120 000 €")).toBeTruthy();
        expect(within(card).queryByText("Audience :")).toBeNull();
        expect(within(card).queryByRole("link")).toBeNull();
      };
      await shown("Mon planning");
      expect(screen.getByRole("heading", { name: "Sans date" })).toBeTruthy();
      await shown("Mes favoris");
      expect(screen.queryByText("Aucun favori pour le moment")).toBeNull();
      expect(screen.queryByText("Annonces retirées du catalogue")).toBeNull();
    });
  });

  it("place « Mon démarrage » sous la liste, et l'omet d'une page vide", async () => {
    setup();
    mocks.fetchFavoriteSales.mockResolvedValue({ ...favoritesResponse(), favorites: [] });
    const { unmount } = renderPage();

    await screen.findByText("Aucun favori pour le moment");
    // L'état vide dit déjà quoi faire : pas de seconde consigne.
    expect(screen.queryByTestId("mon-demarrage-stub")).toBeNull();
    const follows = (first: Element, second: Element) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

    unmount();
    mocks.fetchFavoriteSales.mockResolvedValue(favoritesResponse());
    renderPage();
    const row = await screen.findByRole("article");
    expect(follows(row, screen.getByTestId("mon-demarrage-stub"))).toBe(true);
  });

  it("n'affiche rien quand il n'y a aucun favori", async () => {
    setup();
    mocks.fetchFavoriteSales.mockResolvedValue({ ...favoritesResponse(), favorites: [] });
    renderPage();

    await screen.findByText("Aucun favori pour le moment");
    expect(screen.queryByText("Changements récents")).toBeNull();
    expect(mocks.fetchSaleChangeEvents).not.toHaveBeenCalled();
  });
});

describe("FavoriteSales : « Mon planning »", () => {
  // Only the clock is faked, at midday in Paris: « J-x » counts Paris calendar days, so a real
  // clock between midnight in Paris and midnight UTC would turn « J-3 » into « J-2 ».
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-15T10:00:00Z") });
  });

  const DAY = 86_400_000;
  const inDays = (days: number, hour = 13) => {
    const date = new Date(Date.now() + days * DAY);
    date.setUTCHours(hour, 0, 0, 0);
    return date.toISOString();
  };

  function favorite(
    id: string,
    sale: Record<string, unknown>,
    dossier: Record<string, unknown> = {},
  ) {
    return {
      id: `favorite-${id}`,
      saleId: id,
      favoritedAt: "2026-09-01T10:00:00.000Z",
      sale: {
        ...EXAMPLE_SALE,
        id,
        title: `Vente ${id}`,
        city: id.charAt(0).toUpperCase() + id.slice(1),
        status: "upcoming",
        sale_venue_type: "tribunal",
        ...sale,
      },
      personalStatus: null,
      bidCeilingEur: null,
      bidCeilingSavedAt: null,
      ...dossier,
    };
  }

  function serve(favorites: unknown[]) {
    mocks.fetchFavoriteSales.mockResolvedValue({
      ...favoritesResponse(),
      favorites,
    });
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchSaleChangeEvents.mockResolvedValue({ events: [] });
  }

  function renderPage() {
    return render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FavoriteSales />
      </QueryClientProvider>,
    );
  }

  async function openPlanning() {
    fireEvent.click(await screen.findByRole("tab", { name: "Mon planning" }));
    return screen.findByRole("heading", { name: "Mon planning" });
  }

  it("range les ventes suivies par audience avec « J-x », statut et plafond de « Mon dossier »", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([
      favorite("loin", { sale_date: inDays(30) }),
      favorite(
        "proche",
        { sale_date: inDays(3) },
        { personalStatus: "bidding", bidCeilingEur: 185_000 },
      ),
      favorite("reportee", { sale_date: inDays(10), status: "postponed" }),
    ]);
    renderPage();
    await openPlanning();

    const rows = screen.getAllByRole("article");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("J-3");
    // Le titre court de la vente, jamais son titre stocké.
    expect(rows[0]?.textContent).toContain("Appartement de 68 m² à Proche");
    expect(rows[0]?.textContent).not.toContain("Vente proche");
    expect(rows[0]?.textContent).toContain("Je prépare mon enchère");
    expect(rows[0]?.textContent).toMatch(/185\s000\s€/);
    expect(rows[1]?.textContent).toContain("J-30");
    // Chaque audience au tribunal a son bouton agenda.
    expect(screen.getAllByRole("button", { name: "Ajouter à mon agenda" })).toHaveLength(2);
    // La vente reportée n'est pas datée : mise à part, avec la raison.
    const undated = screen.getByRole("heading", { name: "Sans date" }).parentElement!;
    expect(undated.textContent).toContain("Appartement de 68 m² à Reportee");
    expect(
      screen.getAllByText(/nouvelle date à confirmer/i).map((node) => node.textContent),
    ).toEqual(["Vente reportée · nouvelle date à confirmer"]);
    // Les changements récents et les ventes passées sont dans la vue.
    expect(await screen.findByText(/Aucun changement détecté/)).toBeTruthy();
  });

  it("donne l'avertissement sur les dates une seule fois, quel que soit le nombre de ventes", async () => {
    serve([
      favorite("proche", { sale_date: inDays(3) }),
      favorite("loin", { sale_date: inDays(30) }),
    ]);
    renderPage();
    await openPlanning();
    const panel = document.getElementById("planning-panel")!;
    expect(panel.textContent!.match(/à vérifier auprès de l’avocat poursuivant/g)).toHaveLength(1);
    expect(panel.textContent!.match(/ne se met pas à jour/g)).toHaveLength(1);
  });

  it("montre les créneaux de visite annoncés sur la ligne du planning, et rien sans créneau", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([
      favorite("avec", { sale_date: inDays(10), visit_dates: ["2026-12-02 à 14:00"] }),
      favorite("sans", { sale_date: inDays(20), visit_dates: [], source_blocks: null }),
    ]);
    renderPage();
    await openPlanning();

    const visits = screen.getAllByTestId("planning-visits");
    expect(visits).toHaveLength(1);
    expect(visits[0]?.textContent).toContain("Visite annoncée :");
    expect(visits[0]?.textContent).toContain("14 h 00");
  });

  it("exporte toutes les audiences suivies en un fichier, dans l'ordre des dates", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([
      favorite("loin", { sale_date: inDays(30) }),
      favorite("proche", { sale_date: inDays(3) }),
      favorite("notaire", {
        sale_date: inDays(5),
        sale_venue_type: "notary",
        sale_procedure: null,
        source_blocks: null,
      }),
    ]);
    mocks.downloadCalendar.mockResolvedValue({
      blob: new Blob(["BEGIN:VCALENDAR"]),
      filename: "immojudis-audiences-suivies.ics",
      exported: 1,
      skipped: 1,
    });
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    renderPage();
    await openPlanning();

    fireEvent.click(screen.getByRole("button", { name: /Tout ajouter à mon agenda/ }));

    // Seules les audiences au tribunal partent à l'export, la plus proche d'abord.
    await waitFor(() =>
      expect(mocks.downloadCalendar).toHaveBeenCalledWith({ saleIds: ["proche", "loin"] }),
    );
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect((await screen.findByText(/1 audience dans le fichier/)).textContent).toContain(
      "1 laissée de côté",
    );
    click.mockRestore();
  });

  it("montre le refus du serveur avec ses mots", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([favorite("proche", { sale_date: inDays(3) })]);
    mocks.downloadCalendar.mockRejectedValue(
      Object.assign(new Error("Nous n’ajoutons aucune de ces audiences à votre agenda."), {
        status: 409,
      }),
    );
    renderPage();
    await openPlanning();

    fireEvent.click(screen.getByRole("button", { name: /Tout ajouter à mon agenda/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("Nous n’ajoutons aucune");
  });

  const selectedTab = () => screen.getByRole("tab", { selected: true }).textContent;

  it("ouvre le planning d'abord, puis les cartes à la demande, au clic ou au clavier", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([favorite("proche", { sale_date: inDays(3) })]);
    renderPage();

    expect(await screen.findByRole("heading", { level: 1, name: "Mes ventes" })).toBeTruthy();
    await screen.findByRole("heading", { name: "Mon planning" });
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Mon planning",
      "Mes favoris",
    ]);
    expect(selectedTab()).toBe("Mon planning");

    const planningTab = screen.getByRole("tab", { name: "Mon planning" });
    planningTab.focus();
    fireEvent.keyDown(planningTab, { key: "ArrowRight" });
    expect(selectedTab()).toBe("Mes favoris");
    expect(document.activeElement?.textContent).toBe("Mes favoris");
    expect(screen.queryByRole("heading", { name: "Mon planning" })).toBeNull();

    fireEvent.click(planningTab);
    expect(selectedTab()).toBe("Mon planning");
    expect(window.location.hash).toBe("#planning");
  });

  it("ouvre « Mes favoris » quand aucune audience n'est à venir, sauf avec `#planning`", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([favorite("sansdate", { sale_date: null })]);
    const { unmount } = renderPage();
    await waitFor(() => expect(selectedTab()).toBe("Mes favoris"));

    unmount();
    window.history.replaceState(null, "", "/favoris#planning");
    renderPage();
    expect(await screen.findByRole("heading", { name: "Sans date" })).toBeTruthy();
    expect(selectedTab()).toBe("Mon planning");
  });

  it("rouvre l'onglet choisi au retour sur la page", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([favorite("proche", { sale_date: inDays(3) })]);
    const { unmount } = renderPage();
    await screen.findByRole("article");
    await openFavorites();
    expect(window.location.hash).toBe("#favoris");

    unmount();
    renderPage();
    expect(await screen.findByText("mise à prix")).toBeTruthy();
    expect(selectedTab()).toBe("Mes favoris");
  });

  it("ne relie un onglet à son panneau que quand celui-ci est affiché", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([favorite("proche", { sale_date: inDays(3) })]);
    mocks.fetchSalesAiReviewProjections.mockReturnValue(new Promise(() => undefined));
    renderPage();
    const controlled = () =>
      screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-controls"));

    fireEvent.click(await screen.findByRole("tab", { name: "Mon planning" }));
    expect(controlled()).toEqual([null, null]);
    await openFavorites();
    expect(controlled()).toEqual([null, "favorites-panel"]);
    expect(screen.getByRole("tabpanel").id).toBe("favorites-panel");
  });

  it("garde le compteur de favoris quand tous sont retirés du catalogue", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serveFree();
    mocks.fetchFavoriteSales.mockResolvedValue({
      ...favoritesResponse(),
      favorites: [],
      unavailableSaleIds: ["gone-1", "gone-2"],
      plan: { code: "decouverte", label: "Découverte", feature: "limited", limit: 10 },
    });
    renderPage();

    const removed = (
      await screen.findByRole("heading", { name: "Annonces retirées du catalogue" })
    ).closest("section")!;
    expect(within(removed).getByText(/2 favoris sur 10/)).toBeTruthy();
  });

  it("attend la relecture des dates pour choisir l'onglet, sans annuler le choix de la personne", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([favorite("proche", { sale_date: inDays(3) })]);
    let answer: (value: unknown) => void = () => undefined;
    mocks.fetchSalesAiReviewProjections.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    renderPage();

    await screen.findByText("Chargement de vos ventes…");
    expect(screen.queryByRole("tab", { selected: true })).toBeNull();
    await openFavorites();
    answer({ projections: [] });

    await waitFor(() => expect(screen.getByText("mise à prix")).toBeTruthy());
    expect(selectedTab()).toBe("Mes favoris");
  });

  it("ne change pas d'onglet quand la dernière audience à venir quitte la liste", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([
      favorite("proche", { sale_date: inDays(3) }),
      favorite("sansdate", { sale_date: null }),
    ]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FavoriteSales />
      </QueryClientProvider>,
    );
    await screen.findByRole("article");
    serve([favorite("sansdate", { sale_date: null })]);
    await client.invalidateQueries({ queryKey: ["favorites", "user-1"] });

    expect(await screen.findByText("Aucune vente à venir")).toBeTruthy();
    expect(screen.getByText("Vos ventes datées apparaissent ici, par ordre de date.")).toBeTruthy();
    expect(selectedTab()).toBe("Mon planning");
  });

  it("mène à « Changements récents » visé par l'adresse, une fois la page lue", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    const scrolled: string[] = [];
    // jsdom ne défile pas : la méthode n'y existe pas.
    Element.prototype.scrollIntoView = function scrollIntoView() {
      scrolled.push(this.id);
    };
    serve([favorite("proche", { sale_date: inDays(3) })]);
    window.history.replaceState(null, "", "/favoris#favorite-changes-title");
    renderPage();

    await screen.findByRole("heading", { name: "Mon planning" });
    await waitFor(() => expect(scrolled).toEqual(["favorite-changes-title"]));
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });

  it.each([
    ["decouverte", ["Mes alertes", "Mes ventes débloquées", "Mes comparaisons"]],
    ["analyse", ["Mes alertes", "Mes comparaisons"]],
  ] as const)("propose les liens « Voir aussi » de l'offre %s", async (code, labels) => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([]);
    mocks.fetchFavoriteSales.mockResolvedValue({
      ...favoritesResponse(),
      favorites: [],
      plan: { code, label: "", feature: "limited", limit: 10 },
    });
    renderPage();

    const nav = await screen.findByRole("navigation", { name: "Voir aussi" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(labels);
  });

  it("dit les places prises d'un compte gratuit dans l'onglet « Mes favoris »", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serveFree();
    renderPage();
    await screen.findByRole("heading", { name: "Mon planning" });
    expect(screen.queryByText(/favoris sur/)).toBeNull();

    await openFavorites();
    expect(screen.getByText("2 favoris sur 3")).toBeTruthy();
  });

  /** Ce que le planning donne à lire : son texte et les attributs lus par un lecteur d'écran. */
  function plannedWords(): string {
    const panel = document.getElementById("planning-panel")!;
    const attributes = [...panel.querySelectorAll("*")].flatMap((node) =>
      ["alt", "title", "aria-label"].map((name) => node.getAttribute(name) ?? ""),
    );
    return [panel.textContent ?? "", ...attributes].join(" ");
  }

  function heldOn(saleId: string, fieldKey: AiReviewProjectionReadModel["field_key"]) {
    return { ...blockedProjection(fieldKey), auction_sale_id: saleId };
  }

  // Un appartement dont le titre stocké redit la surface (« Appartement 45 m² »), avec et sans
  // audience datée : ni le titre ni la ligne lieu · type · prix ne reprennent le champ retenu.
  const heldApartment = {
    property_type: "apartment",
    title: "Appartement 45 m²",
    app_surface_m2: 45,
    habitable_surface_m2: 45,
    city: "Lormont",
    department: "33",
    address: null,
    postal_code: null,
    starting_price_eur: 92_000,
    visit_dates: [],
    source_blocks: null,
  };

  it.each([
    ["property.habitable_surface_m2", /45\s?m²/],
    ["property.property_type", /Appartement/],
    ["property.city", /Lormont|\(33\)/],
    ["sale.starting_price_eur", /92\s?000/],
  ] as const)("ne montre jamais un champ retenu (%s) dans le planning", async (field, value) => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([
      favorite("datee", { ...heldApartment, sale_date: inDays(3) }),
      favorite("sansdate", { ...heldApartment, sale_date: null }),
    ]);
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({
      projections: [heldOn("datee", field), heldOn("sansdate", field)],
    });
    renderPage();
    await openPlanning();
    await screen.findByRole("heading", { name: "Sans date" });

    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(plannedWords()).not.toMatch(value);
  });

  it("range une vente dont la date est retenue parmi les ventes sans date", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([favorite("retenue", { ...heldApartment, sale_date: inDays(3) })]);
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({
      projections: [heldOn("retenue", "sale.sale_date")],
    });
    renderPage();
    await openPlanning();

    const undated = (await screen.findByRole("heading", { name: "Sans date" })).parentElement!;
    expect(undated.textContent).toContain("Appartement de 45 m² à Lormont");
    expect(screen.queryAllByRole("article")).toHaveLength(0);
  });

  it("ne reprend pas le titre stocké d'un bien commercial", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([
      favorite("local", {
        property_type: "commercial",
        title: "Local commercial loué au 12 rue Secrète",
        city: "Lyon",
        app_surface_m2: 120,
        sale_date: inDays(3),
      }),
    ]);
    renderPage();
    await openPlanning();

    expect(screen.getByRole("article").textContent).toContain("Local commercial de 120 m² à Lyon");
    expect(plannedWords()).not.toMatch(/rue Secrète|loué/);
  });

  it("applique la relecture aux ventes débloquées d'un compte gratuit, et à elles seules", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serveFree();
    mocks.fetchSaleUnlocksOverview.mockResolvedValue({ status: {}, sales: [{ id: "ouverte" }] });
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({
      projections: [heldOn("ouverte", "property.city")],
    });
    renderPage();
    await openPlanning();

    const [unlocked, other] = await screen.findAllByRole("article");
    expect(unlocked?.textContent).not.toContain("Lormont");
    expect(other?.textContent).toContain("Appartement de 45 m² à Cenon");
    expect(mocks.fetchSalesAiReviewProjections).toHaveBeenCalledWith(["ouverte"]);
  });

  /** Compte gratuit (offre Découverte) : deux favoris, dont un seul débloqué (« ouverte »). */
  function serveFree() {
    serve([
      favorite("ouverte", { ...heldApartment, sale_date: inDays(3) }),
      favorite("publique", { ...heldApartment, city: "Cenon", sale_date: inDays(5) }),
    ]);
    mocks.fetchFavoriteSales.mockResolvedValue({
      ...favoritesResponse(),
      favorites: [
        favorite("ouverte", { ...heldApartment, sale_date: inDays(3) }),
        favorite("publique", { ...heldApartment, city: "Cenon", sale_date: inDays(5) }),
      ],
      plan: { code: "decouverte", label: "Découverte", feature: "limited", limit: 3 },
    });
  }

  it("n'affiche que la vérification tant que les déblocages se chargent", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serveFree();
    mocks.fetchSaleUnlocksOverview.mockReturnValue(new Promise(() => undefined));
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: "Mon planning" }));

    expect(screen.getByRole("status").textContent).toBe("Chargement de vos ventes…");
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    expect(screen.queryByRole("heading", { name: "Sans date" })).toBeNull();
    expect(mocks.fetchSalesAiReviewProjections).not.toHaveBeenCalled();
  });

  it("ne demande aucune relecture quand le compte gratuit n'a débloqué aucun favori", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serveFree();
    mocks.fetchSaleUnlocksOverview.mockResolvedValue({ status: {}, sales: [] });
    renderPage();
    await openPlanning();

    const rows = await screen.findAllByRole("article");
    expect(rows.map((row) => row.querySelector("h2, h3")?.textContent)).toEqual([
      "Appartement de 45 m² à Lormont",
      "Appartement de 45 m² à Cenon",
    ]);
    expect(mocks.fetchSaleUnlocksOverview).toHaveBeenCalled();
    expect(mocks.fetchSalesAiReviewProjections).not.toHaveBeenCalled();
  });

  // Une seule règle d'échec (`getAiReviewFieldResult`, statut « error ») : sans ligne de relecture,
  // rien n'est masqué ni signalé, que la relecture d'un compte Analyse échoue ou que la lecture des
  // déblocages d'un compte gratuit échoue.
  it.each([
    ["la relecture d'un compte Analyse échoue", false],
    ["la lecture des déblocages d'un compte gratuit échoue", true],
  ] as const)("montre le planning tel quel quand %s", async (_case, free) => {
    mocks.checkoutOpen.mockReturnValue(true);
    if (free) {
      serveFree();
      mocks.fetchSaleUnlocksOverview.mockRejectedValue(new Error("indisponible"));
    } else {
      serve([
        favorite("ouverte", { ...heldApartment, sale_date: inDays(3) }),
        favorite("publique", { ...heldApartment, city: "Cenon", sale_date: inDays(5) }),
      ]);
      mocks.fetchSalesAiReviewProjections.mockRejectedValue(new Error("indisponible"));
    }
    renderPage();
    await openPlanning();

    const rows = await screen.findAllByRole("article");
    expect(rows[0]?.textContent).toContain("Appartement de 45 m² à Lormont");
    expect(rows[0]?.textContent).toMatch(/92\s000/);
    expect(screen.queryByText("Chargement de vos ventes…")).toBeNull();
    expect(mocks.fetchSalesAiReviewProjections).toHaveBeenCalledTimes(free ? 0 : 1);
  });

  it.each([
    ["disponible", { remaining: 1 }, true],
    ["utilisé", { remaining: 0 }, false],
    ["utilisé, avec un crédit payé en réserve", { remaining: 0, credits: 1 }, false],
  ])(
    "déblocage du compte %s : la carte d'un favori fermé le promet ou se tait",
    async (_case, status, promised) => {
      mocks.checkoutOpen.mockReturnValue(true);
      serveFree();
      mocks.fetchSaleUnlocksOverview.mockResolvedValue({ status, sales: [{ id: "ouverte" }] });
      mocks.fetchSalesAiReviewProjections.mockResolvedValue({
        projections: [heldOn("ouverte", "sale.starting_price_eur")],
      });
      renderPage();
      await openFavorites();

      // Le favori débloqué, retenu par la relecture, prouve que la réponse est affichée.
      await screen.findAllByText("À confirmer");
      const closed = screen
        .getByRole("heading", { name: "Appartement de 45 m² à Cenon" })
        .closest("li")!;
      expect(closed.textContent?.includes(ACCOUNT_ACCESS_LINE)).toBe(promised);
    },
  );

  const unlockedSale = (id: string, summary: Record<string, unknown> = {}) => ({
    id,
    city: "Toulouse",
    department: "31",
    propertyType: "house",
    startingPriceEur: 80_000,
    saleDate: inDays(4),
    status: "upcoming",
    verificationStatus: "verified",
    venueType: "tribunal",
    ...summary,
  });

  /** Compte gratuit sans aucun favori. */
  function serveFreeWithoutFavorites() {
    serveFree();
    mocks.fetchFavoriteSales.mockResolvedValue({
      ...favoritesResponse(),
      favorites: [],
      plan: { code: "decouverte", label: "Découverte", feature: "limited", limit: 10 },
    });
  }

  it("mêle au planning la vente débloquée hors favoris, sans l'exporter", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serveFree();
    mocks.fetchSaleUnlocksOverview.mockResolvedValue({
      status: {},
      sales: [unlockedSale("ouverte"), unlockedSale("seule")],
    });
    mocks.downloadCalendar.mockRejectedValue(new Error("indisponible"));
    renderPage();

    const rows = await screen.findAllByRole("article");
    expect(rows.map((row) => row.querySelector("h2, h3")?.textContent)).toEqual([
      "Appartement de 45 m² à Lormont",
      "Maison à Toulouse",
      "Appartement de 45 m² à Cenon",
    ]);
    const row = rows[1]!;
    expect(row.textContent).toContain("J-4");
    expect(row.textContent).toContain("Toulouse (31) · Maison");
    expect(row.textContent).toMatch(/Mise à prix 80\s000\s€/);
    expect(within(row).getByText("Débloquée")).toBeTruthy();
    expect(within(row).getByRole("button", { name: /seule/ })).toBeTruthy();
    expect(row.textContent).not.toContain("Mon statut");
    expect(within(row).getByRole("button", { name: "Ajouter à mon agenda" })).toBeTruthy();
    expect(mocks.fetchSalesAiReviewProjections).toHaveBeenCalledWith(["ouverte", "seule"]);
    expect(
      screen.getByText(/Les ventes débloquées qui ne sont pas dans vos favoris n’y figurent pas\./),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Tout ajouter à mon agenda/ }));
    await waitFor(() =>
      expect(mocks.downloadCalendar).toHaveBeenCalledWith({ saleIds: ["ouverte", "publique"] }),
    );
  });

  it.each([
    ["datée", {}],
    ["sans date", { saleDate: null }],
  ])("montre une vente débloquée %s sans aucun favori, jamais la page vide", async (_, summary) => {
    mocks.checkoutOpen.mockReturnValue(true);
    serveFreeWithoutFavorites();
    let answer: (value: unknown) => void = () => undefined;
    mocks.fetchSaleUnlocksOverview.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    renderPage();

    // Tant que les déblocages ne sont pas lus, la page ne se dit pas vide.
    await waitFor(() => expect(mocks.fetchSaleUnlocksOverview).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status").textContent).toBe("Chargement de vos ventes…");
    expect(screen.queryByText("Aucun favori pour le moment")).toBeNull();
    answer({ status: {}, sales: [unlockedSale("seule", summary)] });

    expect(await screen.findByRole("link", { name: "Maison à Toulouse" })).toBeTruthy();
    expect(selectedTab()).toBe("Mon planning");
    expect(screen.queryByText("Aucun favori pour le moment")).toBeNull();
    expect(screen.queryByRole("button", { name: /Ajouter mes audiences/ })).toBeNull();
    await openFavorites();
    expect(screen.getByText("Aucun favori pour le moment")).toBeTruthy();
  });

  it("range sans date une vente débloquée dont la relecture retient la date", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serveFreeWithoutFavorites();
    mocks.fetchSaleUnlocksOverview.mockResolvedValue({
      status: {},
      sales: [unlockedSale("seule")],
    });
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({
      projections: [heldOn("seule", "sale.sale_date")],
    });
    renderPage();

    const undated = (await screen.findByRole("heading", { name: "Sans date" })).parentElement!;
    expect(undated.textContent).toContain("Maison à Toulouse");
    expect(undated.textContent).toContain("Débloquée");
    expect(screen.queryAllByRole("article")).toHaveLength(0);
  });

  it.each([
    ["avec des favoris", true],
    ["sans favori", false],
  ])("dit que les déblocages n'ont pas pu être lus, %s, et réessaie", async (_, withFavorites) => {
    mocks.checkoutOpen.mockReturnValue(true);
    if (withFavorites) serveFree();
    else serveFreeWithoutFavorites();
    mocks.fetchSaleUnlocksOverview
      .mockRejectedValueOnce(new Error("indisponible"))
      .mockResolvedValueOnce({ status: {}, sales: [unlockedSale("seule")] });
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Vos ventes débloquées n’ont pas pu être chargées.");
    expect(screen.queryByText("Aucun favori pour le moment")).toBeNull();
    expect(screen.queryAllByRole("article")).toHaveLength(withFavorites ? 2 : 0);

    fireEvent.click(within(alert).getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByRole("link", { name: "Maison à Toulouse" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ne lit jamais les déblocages d'un compte Analyse", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([favorite("proche", { sale_date: inDays(3) })]);
    renderPage();

    await screen.findByRole("article");
    expect(mocks.fetchSaleUnlocksOverview).not.toHaveBeenCalled();
  });

  it("replie les favoris « Archivé » à venir en bas du planning, hors de l'export", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([
      favorite("rangee", { sale_date: inDays(2) }, { personalStatus: "archived" }),
      favorite("proche", { sale_date: inDays(3) }),
    ]);
    mocks.downloadCalendar.mockRejectedValue(new Error("indisponible"));
    renderPage();

    const title = await screen.findByText("Archivées (1)");
    const section = title.closest("details")!;
    expect(section.open).toBe(false);
    expect(within(section).getByText("Appartement de 68 m² à Rangee")).toBeTruthy();
    const exportButton = screen.getByRole("button", { name: /Tout ajouter à mon agenda/ });
    expect(
      exportButton.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(exportButton);
    await waitFor(() =>
      expect(mocks.downloadCalendar).toHaveBeenCalledWith({ saleIds: ["proche"] }),
    );
  });

  it("ne dit pas « aucune audience à venir » quand les seules à venir sont archivées", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serve([favorite("rangee", { sale_date: inDays(2) }, { personalStatus: "archived" })]);
    renderPage();
    await openPlanning();

    expect(screen.getByText("Archivées (1)")).toBeTruthy();
    expect(screen.queryByText("Aucune vente à venir")).toBeNull();
    expect(screen.queryByRole("button", { name: /Ajouter mes audiences/ })).toBeNull();
  });

  it("applique la relecture à la carte d'un favori débloqué dans « Mes favoris »", async () => {
    mocks.checkoutOpen.mockReturnValue(true);
    serveFree();
    mocks.fetchSaleUnlocksOverview.mockResolvedValue({ status: {}, sales: [{ id: "ouverte" }] });
    mocks.fetchSalesAiReviewProjections.mockResolvedValue({
      projections: [heldOn("ouverte", "sale.starting_price_eur")],
    });
    renderPage();
    await openFavorites();

    const unlocked = (
      await screen.findByRole("heading", { name: "Appartement de 45 m² à Lormont" })
    ).closest("li")!;
    const other = screen
      .getByRole("heading", { name: "Appartement de 45 m² à Cenon" })
      .closest("li")!;
    await waitFor(() => expect(unlocked.textContent).not.toMatch(/92\s000/));
    expect(within(unlocked).getAllByText("À confirmer").length).toBeGreaterThan(0);
    expect(other.textContent).toMatch(/92\s000/);
    expect(mocks.fetchSalesAiReviewProjections).toHaveBeenCalledWith(["ouverte"]);
  });
});
