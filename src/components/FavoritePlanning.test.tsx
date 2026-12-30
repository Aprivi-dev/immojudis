// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { FavoriteSales } from "./FavoriteSales";

// La page avec le vrai cœur : mettre en favori une vente débloquée depuis sa ligne du planning.
const mocks = vi.hoisted(() => ({
  favorites: vi.fn(),
  unlocks: vi.fn(),
  add: vi.fn(),
  remove: vi.fn(),
  track: vi.fn(),
  read: vi.fn(async () => ({ data: null, error: null })),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "user-1" }, loading: false }),
}));
vi.mock("@/lib/client-api", () => ({
  fetchFavoriteSales: mocks.favorites,
  fetchSaleUnlocksOverview: mocks.unlocks,
  fetchSalesAiReviewProjections: vi.fn(async () => ({ projections: [] })),
  fetchFollowedSaleSnapshots: vi.fn(async () => ({ snapshots: [] })),
  addFavoriteSale: mocks.add,
  removeFavoriteSale: mocks.remove,
  fetchFavoriteDossier: vi.fn(async () => ({ dossier: null })),
}));
vi.mock("@/hooks/use-analysis-checkout-open", () => ({ useAnalysisCheckoutOpen: () => true }));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/hooks/use-viewed-sales", () => ({ useViewedSales: () => ({ isViewed: () => false }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./MonDemarrage", () => ({ MonDemarrage: () => null }));
vi.mock("@/integrations/supabase/client", () => {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: mocks.read,
  };
  return { supabase: { from: () => query } };
});

const SALE_DATE = "2026-10-20T09:00:00.000Z";
const FAVORITE = {
  id: "favorite-1",
  saleId: "sale-1",
  favoritedAt: "2026-10-15T10:00:00.000Z",
  sale: { ...EXAMPLE_SALE, id: "sale-1", sale_date: SALE_DATE, status: "upcoming" },
  personalStatus: null,
  bidCeilingEur: null,
  bidCeilingSavedAt: null,
};
const list = (favorites: unknown[]) => ({
  favorites,
  unavailableSaleIds: [],
  plan: { code: "decouverte", label: "Découverte", feature: "limited", limit: 10 },
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-15T10:00:00Z") });
  mocks.favorites.mockResolvedValue(list([]));
  mocks.unlocks.mockResolvedValue({
    status: { remaining: 0 },
    sales: [
      {
        id: "sale-1",
        city: "Bordeaux",
        department: "33",
        propertyType: "apartment",
        startingPriceEur: 92_000,
        saleDate: SALE_DATE,
        status: "upcoming",
        verificationStatus: "verified",
        venueType: "tribunal",
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function serveAdd() {
  mocks.add.mockImplementation(async () => {
    mocks.favorites.mockResolvedValue(list([FAVORITE]));
    return { favorite: null, created: true, plan: { limit: 10 } };
  });
}

function renderPage() {
  render(
    <QueryClientProvider
      // La durée de fraîcheur du site (`app/providers.tsx`) : un état périmé y resterait affiché.
      client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } })}
    >
      <FavoriteSales />
    </QueryClientProvider>,
  );
}

/** Sous un favori sans rien d'enregistré : le lien vers « Mon dossier ». */
const NOTE_LINK = "Noter mon statut sur la fiche";

async function touchHeart() {
  renderPage();
  const heart = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Ajouter aux favoris",
  });
  await waitFor(() => expect(heart.disabled).toBe(false));
  heart.focus();
  fireEvent.click(heart);
}

describe("FavoritePlanning : mettre en favori une vente débloquée", () => {
  it("la garde à sa place, une seule fois, avec « Mon dossier »", async () => {
    serveAdd();
    await touchHeart();

    expect(await screen.findByText(NOTE_LINK)).toBeTruthy();
    expect(mocks.add).toHaveBeenCalledWith({ data: { saleId: "sale-1" } });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.queryByText("Débloquée")).toBeNull();
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Mon planning");
  });

  it("garde le focus sur la ligne quand le cœur disparaît", async () => {
    serveAdd();
    await touchHeart();

    const status = await screen.findByText(NOTE_LINK);
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement?.contains(status)).toBe(true);
    expect(screen.getByRole("article").contains(document.activeElement)).toBe(true);
  });

  it("garde le cœur désactivé tant que la liste n'est pas relue : un second clic n'ajoute rien", async () => {
    let answer!: (value: unknown) => void;
    mocks.add.mockImplementation(async () => {
      mocks.favorites.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      return { favorite: null, created: true, plan: { limit: null } };
    });
    await touchHeart();
    await waitFor(() => expect(mocks.favorites).toHaveBeenCalledTimes(2));
    // Laisse finir tout ce qui n'attend pas la liste.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    const heart = screen.getByRole<HTMLButtonElement>("button", { name: "Ajouter aux favoris" });
    expect(heart.disabled).toBe(true);
    fireEvent.click(heart);
    await act(async () => answer(list([FAVORITE])));

    expect(await screen.findByText(NOTE_LINK)).toBeTruthy();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.track.mock.calls).toEqual([["favorite_added"]]);
  });

  it("rend le cœur sans annoncer d'échec quand la relecture de la liste échoue", async () => {
    mocks.add.mockImplementation(async () => {
      mocks.favorites.mockRejectedValue(new Error("indisponible"));
      return { favorite: null, created: true, plan: { limit: null } };
    });
    await touchHeart();
    await waitFor(() => expect(mocks.favorites).toHaveBeenCalledTimes(2));

    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Ajouter aux favoris" }).disabled,
      ).toBe(false),
    );
    expect(mocks.toast.success).toHaveBeenCalledTimes(1);
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("propose toujours l'ajout après un retrait depuis « Mes favoris »", async () => {
    serveAdd();
    mocks.remove.mockImplementation(async () => {
      mocks.favorites.mockResolvedValue(list([]));
      return { ok: true, removed: true, dossier: null };
    });
    await touchHeart();
    await screen.findByText(NOTE_LINK);
    fireEvent.click(screen.getByRole("tab", { name: "Mes favoris" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retirer des favoris" }));
    await screen.findByText("Aucun favori pour le moment");
    fireEvent.click(screen.getByRole("tab", { name: "Mon planning" }));

    expect(await screen.findByText("Débloquée")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ajouter aux favoris" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retirer des favoris" })).toBeNull();
  });

  it("ne lit pas l'état de chaque ligne : la liste des favoris l'a déjà dit", async () => {
    const { status, sales } = await mocks.unlocks();
    mocks.unlocks.mockClear();
    mocks.unlocks.mockResolvedValue({
      status,
      sales: Array.from({ length: 12 }, (_, index) => ({ ...sales[0], id: `sale-${index}` })),
    });
    renderPage();

    expect(await screen.findAllByRole("button", { name: "Ajouter aux favoris" })).toHaveLength(12);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.unlocks).toHaveBeenCalledTimes(1);
  });

  it("dit la limite de favoris atteinte et laisse la vente telle quelle", async () => {
    // Le refus du déclencheur de la base, tel que l'API le transmet.
    const refusal =
      "Quota de 10 favoris gratuits atteint. Retirez un favori pour en ajouter un autre.";
    mocks.add.mockRejectedValue(
      Object.assign(new Error(refusal), { status: 409, code: "CONFLICT" }),
    );
    await touchHeart();

    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(refusal));
    expect(screen.getByText("Débloquée")).toBeTruthy();
  });
});
