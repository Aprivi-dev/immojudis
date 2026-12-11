// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { emptyFavoriteDossier, type FavoriteDossier } from "@/lib/favorite-dossier-shared";
import type { AuctionSale } from "@/lib/types";
import { SalePreparationStepsForAccount } from "./SalePreparationStepsForAccount";

const mocks = vi.hoisted(() => ({
  auth: { user: { id: "user-1" } as { id: string } | null, loading: false },
  fetchDossier: vi.fn(),
  saveDossier: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/lib/client-api", () => ({
  fetchFavoriteDossier: mocks.fetchDossier,
  saveFavoriteDossier: mocks.saveDossier,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: mocks.toastError } }));

const SALE_ID = "sale-1";
const SALE: AuctionSale = { ...EXAMPLE_SALE, sale_date: "2099-11-19T09:30:00+01:00" };
const NOTHING_DONE = { visite: false, pieces: false, avocat: false, garantie: false };

function dossier(overrides: Partial<FavoriteDossier> = {}): { dossier: FavoriteDossier } {
  return {
    dossier: {
      ...emptyFavoriteDossier(SALE_ID),
      followed: true,
      preparationSteps: NOTHING_DONE,
      ...overrides,
    },
  };
}

function renderList() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SalePreparationStepsForAccount
        saleId={SALE_ID}
        sale={SALE}
        ceiling={{ href: "#calculation", term: "enchère plafond" }}
      />
    </QueryClientProvider>,
  );
}

const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });

beforeEach(() => {
  mocks.auth.user = { id: "user-1" };
  mocks.auth.loading = false;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SalePreparationStepsForAccount", () => {
  it("shows no checkbox and nothing done for a sale the account does not follow", async () => {
    mocks.fetchDossier.mockResolvedValue({ dossier: emptyFavoriteDossier(SALE_ID) });
    renderList();
    await waitFor(() => expect(mocks.fetchDossier).toHaveBeenCalledWith(SALE_ID));
    expect(screen.getByRole("region", { name: "Préparer mon audience" })).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByText("Enchère plafond enregistrée")).toBeNull();
  });

  it("reads the steps done, the saved ceiling and the status from « Mon dossier »", async () => {
    mocks.fetchDossier.mockResolvedValue(
      dossier({
        preparationSteps: { ...NOTHING_DONE, pieces: true },
        bidCeilingEur: 150_000,
        bidCeilingSavedAt: "2026-12-01T10:00:00Z",
        personalStatus: "won",
      }),
    );
    renderList();
    expect(
      (await screen.findAllByRole("checkbox")).map((item) => item.getAttribute("aria-labelledby")),
    ).toEqual([
      "sale-step-visite-title",
      "sale-step-pieces-title",
      "sale-step-avocat-title",
      "sale-step-garantie-title",
    ]);
    expect(box("Consulter les conditions et les pièces officielles").checked).toBe(true);
    expect(box("Mandater un avocat").checked).toBe(false);
    expect(screen.getByText("Enchère plafond enregistrée")).toBeTruthy();
  });

  it("shows no checkbox while the account cannot save them yet (column not migrated)", async () => {
    mocks.fetchDossier.mockResolvedValue(
      dossier({ preparationSteps: null, bidCeilingEur: 150_000, bidCeilingSavedAt: "2026-12-01" }),
    );
    renderList();
    expect(await screen.findByText("Enchère plafond enregistrée")).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("checks the step at once and saves every step of the list", async () => {
    mocks.fetchDossier.mockResolvedValue(dossier());
    let resolve: (value: unknown) => void = () => {};
    mocks.saveDossier.mockReturnValue(new Promise((done) => (resolve = done)));
    renderList();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Mandater un avocat" }));

    expect(box("Mandater un avocat").checked).toBe(true);
    expect(box("Mandater un avocat").getAttribute("aria-busy")).toBe("true");
    await waitFor(() =>
      expect(mocks.saveDossier).toHaveBeenCalledWith({
        data: { saleId: SALE_ID, preparationSteps: { ...NOTHING_DONE, avocat: true } },
      }),
    );
    // Un second clic pendant l'enregistrement est ignoré.
    fireEvent.click(box("Préparer la garantie pour enchérir"));
    expect(mocks.saveDossier).toHaveBeenCalledTimes(1);

    resolve(dossier({ preparationSteps: { ...NOTHING_DONE, avocat: true } }));
    await waitFor(() => expect(box("Mandater un avocat").getAttribute("aria-busy")).toBe("false"));
    expect(box("Mandater un avocat").checked).toBe(true);
    expect(box("Préparer la garantie pour enchérir").checked).toBe(false);
  });

  it("puts the step back and says so when the save fails", async () => {
    mocks.fetchDossier.mockResolvedValue(dossier());
    mocks.saveDossier.mockRejectedValue(new Error("Enregistrement du dossier impossible"));
    renderList();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Mandater un avocat" }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(box("Mandater un avocat").checked).toBe(false));
  });
});
