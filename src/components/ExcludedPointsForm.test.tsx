// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXCLUDED_POINT_LABELS, EXCLUDED_POINTS } from "@/lib/excluded-points-list";

const mocks = vi.hoisted(() => ({
  fetchProfile: vi.fn(),
  savePoints: vi.fn(),
  analysis: vi.fn<() => boolean | undefined>(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/client-api", () => ({
  fetchInvestorProfile: mocks.fetchProfile,
  saveExcludedPoints: mocks.savePoints,
}));
vi.mock("@/hooks/use-has-analysis-access", () => ({ useHasAnalysisAccess: mocks.analysis }));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));

import { ExcludedPointsForm } from "./ExcludedPointsForm";

const INTRO =
  "Cochez ce que vous ne voulez pas dans un bien : chaque fiche vous indique ce que l’annonce et les pièces en disent. Immojudis n’en tire aucun avis sur la vente.";
const NOTE = "Vos alertes email n’en tiennent pas compte. Ces choix ne sont visibles que de vous.";
const OFFER_LINK = { name: "Voir l’offre Analyse" };

const profile = (excludedPoints: string[]) => ({
  profile: {
    downPaymentEur: null,
    targetMarginPct: null,
    worksPerM2Eur: null,
    strategy: "louer",
    excludedPoints,
  },
});

function renderForm() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ExcludedPointsForm userId="user-1" />
    </QueryClientProvider>,
  );
}

const group = () => screen.findByRole("group", { name: "Mes points à écarter" });
const box = (label: string) => screen.getByRole("checkbox", { name: label }) as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: "Enregistrer mes points à écarter" });

beforeEach(() => {
  mocks.fetchProfile.mockResolvedValue({ profile: null });
  mocks.analysis.mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ExcludedPointsForm", () => {
  it("présente les sept points de la liste fermée, dans son ordre, avec les textes validés", async () => {
    renderForm();
    const fieldset = await group();
    expect(
      within(fieldset)
        .getAllByRole("checkbox")
        .map((item) => item.closest("label")?.textContent),
    ).toEqual(EXCLUDED_POINTS.map((key) => EXCLUDED_POINT_LABELS[key]));
    expect(
      within(fieldset)
        .getAllByRole("checkbox")
        .every((item) => !(item as HTMLInputElement).checked),
    ).toBe(true);
    expect(screen.getByRole("heading", { level: 2, name: "Mes points à écarter" })).toBeTruthy();
    expect(screen.getByText(INTRO)).toBeTruthy();
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.queryByRole("link", OFFER_LINK)).toBeNull();
  });

  it("n'emploie aucun mot qui ferait d'un choix un avis d'Immojudis", async () => {
    mocks.fetchProfile.mockResolvedValue(profile(["occupied"]));
    const { container, unmount } = renderForm();
    await group();
    let text = container.textContent ?? "";
    unmount();
    mocks.analysis.mockReturnValue(false);
    const reserved = renderForm();
    await screen.findByRole("link", OFFER_LINK);
    text = (text + reserved.container.textContent).toLocaleLowerCase("fr-FR");
    for (const word of [
      "conseil",
      "recommand",
      "garanti",
      "décote",
      "bonne affaire",
      "à éviter",
      "idéal",
      "critères éliminatoires",
    ]) {
      expect(text).not.toContain(word);
    }
  });

  it("enregistre les cases cochées, dans l'ordre de la liste", async () => {
    mocks.savePoints.mockResolvedValue(profile(["occupied", "asbestos"]));
    renderForm();
    await group();

    fireEvent.click(box("Amiante"));
    fireEvent.click(box("Bien occupé"));
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(mocks.savePoints).toHaveBeenCalledWith({
        data: { excludedPoints: ["occupied", "asbestos"] },
      }),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Vos points à écarter sont enregistrés.");
    await waitFor(() => expect(box("Bien occupé").checked).toBe(true));
  });

  it("reprend les points enregistrés, et une liste décochée les efface", async () => {
    mocks.fetchProfile.mockResolvedValue(profile(["rented", "easement"]));
    mocks.savePoints.mockResolvedValue(profile([]));
    renderForm();
    await group();
    expect(box("Bien loué").checked).toBe(true);
    expect(box("Servitude").checked).toBe(true);

    fireEvent.click(box("Bien loué"));
    fireEvent.click(box("Servitude"));
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(mocks.savePoints).toHaveBeenCalledWith({ data: { excludedPoints: [] } }),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Vos points à écarter sont effacés.");
  });

  it("sans l'offre Analyse, mène à l'offre au lieu d'un formulaire grisé, et laisse effacer les points gardés", async () => {
    mocks.analysis.mockReturnValue(false);
    mocks.fetchProfile.mockResolvedValue(profile(["no_visit"]));
    mocks.savePoints.mockResolvedValue({ profile: null });
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    renderForm();

    expect((await screen.findByRole("link", OFFER_LINK)).getAttribute("href")).toBe("/offres");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Aucune visite annoncée",
    ]);

    const erase = screen.getByRole("button", { name: "Effacer mes points à écarter" });
    fireEvent.click(erase);
    expect(mocks.savePoints).not.toHaveBeenCalled();
    fireEvent.click(erase);
    await waitFor(() =>
      expect(mocks.savePoints).toHaveBeenCalledWith({ data: { excludedPoints: [] } }),
    );
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("n'envoie rien tant que les cases sont celles qui sont enregistrées", async () => {
    renderForm();
    await group();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(saveButton());

    fireEvent.click(box("Servitude"));
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(box("Servitude"));
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(saveButton().closest("form") as HTMLFormElement);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.savePoints).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("sur une lecture en échec, n'affiche aucune case et propose de relancer la lecture", async () => {
    mocks.fetchProfile.mockRejectedValueOnce(new Error("indisponible"));
    mocks.fetchProfile.mockResolvedValueOnce(profile(["rented"]));
    renderForm();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Vos points à écarter n’ont pas pu être chargés.",
    );
    expect(screen.getByRole("heading", { level: 2, name: "Mes points à écarter" })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Enregistrer mes points à écarter" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await group();
    expect(mocks.fetchProfile).toHaveBeenCalledTimes(2);
    expect(box("Bien loué").checked).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("n'enregistre rien tant que l'offre du compte n'est pas connue", async () => {
    mocks.analysis.mockReturnValue(undefined);
    renderForm();
    expect(((await group()) as HTMLFieldSetElement).disabled).toBe(true);
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("link", OFFER_LINK)).toBeNull();
    expect(screen.queryByRole("button", { name: "Effacer mes points à écarter" })).toBeNull();
  });
});
