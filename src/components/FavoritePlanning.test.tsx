// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { FavoriteSales } from "./FavoriteSales";

// La page avec le vrai cœur : mettre en favori une vente débloquée depuis sa ligne du planning.
const mocks = vi.hoisted(() => ({
  favorites: vi.fn(),
  unlocks: vi.fn(),
  add: vi.fn(),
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
}));
vi.mock("@/hooks/use-analysis-checkout-open", () => ({ useAnalysisCheckoutOpen: () => true }));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/hooks/use-viewed-sales", () => ({ useViewedSales: () => ({ isViewed: () => false }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./MonDemarrage", () => ({ MonDemarrage: () => null }));
vi.mock("@/integrations/supabase/client", () => {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: null, error: null }),
  };
  return { supabase: { from: () => query } };
});

const SALE_DATE = "2026-10-20T09:00:00.000Z";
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

async function touchHeart() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <FavoriteSales />
    </QueryClientProvider>,
  );
  const heart = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Ajouter aux favoris",
  });
  await waitFor(() => expect(heart.disabled).toBe(false));
  fireEvent.click(heart);
}

describe("FavoritePlanning : mettre en favori une vente débloquée", () => {
  it("la garde à sa place, une seule fois, avec « Mon dossier »", async () => {
    mocks.add.mockImplementation(async () => {
      mocks.favorites.mockResolvedValue(
        list([
          {
            id: "favorite-1",
            saleId: "sale-1",
            favoritedAt: "2026-10-15T10:00:00.000Z",
            sale: { ...EXAMPLE_SALE, id: "sale-1", sale_date: SALE_DATE, status: "upcoming" },
            personalStatus: null,
            bidCeilingEur: null,
            bidCeilingSavedAt: null,
          },
        ]),
      );
      return { favorite: null, created: true, plan: { limit: 10 } };
    });
    await touchHeart();

    expect(await screen.findByText("Mon statut :")).toBeTruthy();
    expect(mocks.add).toHaveBeenCalledWith({ data: { saleId: "sale-1" } });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.queryByText("Débloquée, pas dans vos favoris")).toBeNull();
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Mon planning");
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
    expect(screen.getByText("Débloquée, pas dans vos favoris")).toBeTruthy();
  });
});
