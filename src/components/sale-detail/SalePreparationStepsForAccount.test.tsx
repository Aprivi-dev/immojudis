// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import overviewStyles from "./SaleOverview.module.css";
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

const box = (title: string) =>
  screen.getByRole<HTMLInputElement>("checkbox", { name: `${title} : fait` });
const keyStep = (title: string) =>
  screen
    .getAllByRole("listitem")
    .find((item) => item.textContent?.includes(title))!
    .classList.contains(overviewStyles.keyStep);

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
      "sale-step-visite-title sale-step-visite-title-done",
      "sale-step-pieces-title sale-step-pieces-title-done",
      "sale-step-avocat-title sale-step-avocat-title-done",
      "sale-step-garantie-title sale-step-garantie-title-done",
    ]);
    expect(box("Consulter les conditions et les pièces officielles").checked).toBe(true);
    expect(box("Mandater un avocat").checked).toBe(false);
    expect(screen.getByText("Enchère plafond enregistrée")).toBeTruthy();
    // Remporté : la surenchère et le paiement passent au premier plan, plus l'audience.
    expect(keyStep("Délai de surenchère")).toBe(true);
    expect(keyStep("Paiement du prix et des frais")).toBe(true);
    expect(keyStep("Audience d’adjudication")).toBe(false);
  });

  it("keeps the hearing first while the sale has no outcome in « Mon dossier »", async () => {
    mocks.fetchDossier.mockResolvedValue(dossier({ personalStatus: "bidding" }));
    renderList();
    await screen.findAllByRole("checkbox");
    expect(keyStep("Audience d’adjudication")).toBe(true);
    expect(keyStep("Délai de surenchère")).toBe(false);
    expect(keyStep("Paiement du prix et des frais")).toBe(false);
  });

  it("shows no checkbox while the account cannot save them yet (column not migrated)", async () => {
    mocks.fetchDossier.mockResolvedValue(
      dossier({ preparationSteps: null, bidCeilingEur: 150_000, bidCeilingSavedAt: "2026-12-01" }),
    );
    renderList();
    expect(await screen.findByText("Enchère plafond enregistrée")).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("checks at once, saves the whole list after each click and says when it is saved", async () => {
    mocks.fetchDossier.mockResolvedValue(dossier());
    const answers: Array<(value: unknown) => void> = [];
    mocks.saveDossier.mockImplementation(() => new Promise((done) => answers.push(done)));
    renderList();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Mandater un avocat : fait" }));

    expect(box("Mandater un avocat").checked).toBe(true);
    expect(box("Mandater un avocat").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("");
    await waitFor(() =>
      expect(mocks.saveDossier).toHaveBeenCalledWith({
        data: { saleId: SALE_ID, preparationSteps: { ...NOTHING_DONE, avocat: true } },
      }),
    );
    // Un second clic pendant l'enregistrement compte : il part de l'état en attente, et attend son tour.
    fireEvent.click(box("Préparer la garantie pour enchérir"));
    expect(box("Mandater un avocat").checked).toBe(true);
    expect(box("Préparer la garantie pour enchérir").checked).toBe(true);
    expect(mocks.saveDossier).toHaveBeenCalledTimes(1);

    // La première réponse ne défait pas le second clic.
    answers[0](dossier({ preparationSteps: { ...NOTHING_DONE, avocat: true } }));
    await waitFor(() => expect(mocks.saveDossier).toHaveBeenCalledTimes(2));
    expect(mocks.saveDossier).toHaveBeenLastCalledWith({
      data: {
        saleId: SALE_ID,
        preparationSteps: { ...NOTHING_DONE, avocat: true, garantie: true },
      },
    });
    expect(box("Préparer la garantie pour enchérir").checked).toBe(true);
    expect(box("Mandater un avocat").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("");

    answers[1](dossier({ preparationSteps: { ...NOTHING_DONE, avocat: true, garantie: true } }));
    await waitFor(() => expect(box("Mandater un avocat").getAttribute("aria-busy")).toBe("false"));
    expect(box("Mandater un avocat").checked).toBe(true);
    expect(box("Préparer la garantie pour enchérir").checked).toBe(true);
    expect(screen.getByRole("status").textContent).toBe(
      "Préparer la garantie pour enchérir : fait",
    );
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("puts the step back and says so when the save fails", async () => {
    mocks.fetchDossier.mockResolvedValue(dossier());
    mocks.saveDossier.mockRejectedValue(new Error("Enregistrement du dossier impossible"));
    renderList();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Mandater un avocat : fait" }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(box("Mandater un avocat").checked).toBe(false));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("reads the file again when the sale is no longer followed, and drops the checkboxes", async () => {
    mocks.fetchDossier
      .mockResolvedValueOnce(dossier())
      .mockResolvedValueOnce({ dossier: emptyFavoriteDossier(SALE_ID) });
    mocks.saveDossier.mockRejectedValue(
      Object.assign(
        new Error("Suivez d’abord cette vente (le cœur) pour enregistrer votre dossier."),
        {
          status: 404,
        },
      ),
    );
    renderList();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Mandater un avocat : fait" }));

    await waitFor(() => expect(mocks.fetchDossier).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryAllByRole("checkbox")).toHaveLength(0));
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
  });
});
