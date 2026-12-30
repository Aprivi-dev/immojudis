// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchProfile: vi.fn(),
  saveProfile: vi.fn(),
  deleteProfile: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/client-api", () => ({
  fetchInvestorProfile: mocks.fetchProfile,
  saveInvestorProfile: mocks.saveProfile,
  deleteInvestorProfile: mocks.deleteProfile,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));

import { InvestorProfileForm } from "./InvestorProfileForm";

function renderForm(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <InvestorProfileForm userId="user-1" />
    </QueryClientProvider>,
  );
}

const saved = {
  downPaymentEur: 40_000,
  targetMarginPct: 12.5,
  worksPerM2Eur: 800,
  strategy: "revendre" as const,
  excludedPoints: [],
};

beforeEach(() => {
  mocks.fetchProfile.mockResolvedValue({ profile: null });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("InvestorProfileForm", () => {
  it("propose un formulaire vide sans profil, sans bouton d'effacement", async () => {
    renderForm();
    expect(await screen.findByLabelText("Stratégie")).toBeTruthy();
    expect((screen.getByLabelText("Apport personnel") as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "Effacer mon profil" })).toBeNull();
  });

  it("reprend les valeurs enregistrées", async () => {
    mocks.fetchProfile.mockResolvedValue({ profile: saved });
    renderForm();

    expect(((await screen.findByLabelText("Stratégie")) as HTMLSelectElement).value).toBe(
      "revendre",
    );
    expect((screen.getByLabelText("Apport personnel") as HTMLInputElement).value).toMatch(
      /^40\s000$/,
    );
    expect((screen.getByLabelText("Marge cible") as HTMLInputElement).value).toBe("12,5");
    expect((screen.getByLabelText("Travaux au m²") as HTMLInputElement).value).toBe("800");
    expect(screen.getByRole("button", { name: "Effacer mon profil" })).toBeTruthy();
  });

  it("enregistre les hypothèses saisies, chacune facultative", async () => {
    mocks.saveProfile.mockResolvedValue({ profile: saved });
    renderForm();

    fireEvent.change(await screen.findByLabelText("Stratégie"), { target: { value: "louer" } });
    fireEvent.change(screen.getByLabelText("Apport personnel"), { target: { value: "40 000" } });
    fireEvent.change(screen.getByLabelText("Marge cible"), { target: { value: "12,5" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer mon profil" }));

    await waitFor(() =>
      expect(mocks.saveProfile).toHaveBeenCalledWith({
        data: {
          downPaymentEur: 40_000,
          targetMarginPct: 12.5,
          worksPerM2Eur: null,
          strategy: "louer",
        },
      }),
    );
    expect(mocks.toastSuccess).toHaveBeenCalled();
  });

  it("refuse une valeur illisible ou hors borne sans rien envoyer", async () => {
    renderForm();

    fireEvent.change(await screen.findByLabelText("Marge cible"), { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer mon profil" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Marge cible");
    // L'erreur est au champ, qui reçoit le focus.
    const margin = screen.getByLabelText("Marge cible");
    expect(document.activeElement).toBe(margin);
    expect(margin.getAttribute("aria-invalid")).toBe("true");
    expect(margin.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
    expect(screen.getByLabelText("Apport personnel").getAttribute("aria-invalid")).toBeNull();

    fireEvent.change(screen.getByLabelText("Marge cible"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer mon profil" }));
    expect((await screen.findByRole("alert")).textContent).toContain("au moins une hypothèse");
    expect(mocks.saveProfile).not.toHaveBeenCalled();
  });

  it("efface le profil après confirmation, et pas sans elle", async () => {
    mocks.fetchProfile.mockResolvedValue({ profile: saved });
    mocks.deleteProfile.mockResolvedValue({ ok: true, removed: true });
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    renderForm();

    const button = await screen.findByRole("button", { name: "Effacer mon profil" });
    fireEvent.click(button);
    expect(mocks.deleteProfile).not.toHaveBeenCalled();

    fireEvent.click(button);
    await waitFor(() => expect(mocks.deleteProfile).toHaveBeenCalled());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledWith(
      "Effacer votre profil d’investisseur et vos points à écarter ? Les calculs de plafond repartiront de leurs hypothèses de départ.",
    );
    // Le formulaire repart à vide une fois le profil effacé.
    await waitFor(() =>
      expect((screen.getByLabelText("Apport personnel") as HTMLInputElement).value).toBe(""),
    );
  });

  it("affiche « Effacer mon profil » pour un profil qui n'a que des points à écarter", async () => {
    mocks.fetchProfile.mockResolvedValue({
      profile: {
        downPaymentEur: null,
        targetMarginPct: null,
        worksPerM2Eur: null,
        strategy: null,
        excludedPoints: ["occupied"],
      },
    });
    renderForm();
    expect(await screen.findByRole("button", { name: "Effacer mon profil" })).toBeTruthy();
  });

  describe("saisie en cours quand le profil enregistré change", () => {
    const pointsOnly = {
      downPaymentEur: null,
      targetMarginPct: null,
      worksPerM2Eur: null,
      strategy: null,
      excludedPoints: ["no_visit"],
    };

    // Le profil change comme après un enregistrement ailleurs dans la page ; l'attente laisse passer
    // la notification de React Query, qui part après le rendu en cours.
    async function storeProfile(client: QueryClient, profile: unknown) {
      await act(async () => {
        client.setQueryData(["investor-profile", "user-1"], { profile });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }

    function startTyping(client: QueryClient) {
      renderForm(client);
      return screen.findByLabelText("Marge cible").then((field) => {
        fireEvent.change(field, { target: { value: "20" } });
        return field as HTMLInputElement;
      });
    }

    it("la garde quand un compte sans profil enregistre ses premiers points", async () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const field = await startTyping(client);
      expect(screen.queryByRole("button", { name: "Effacer mon profil" })).toBeNull();

      await storeProfile(client, pointsOnly);
      expect(screen.getByRole("button", { name: "Effacer mon profil" })).toBeTruthy();
      expect(field.isConnected).toBe(true);
      expect(field.value).toBe("20");
    });

    it("la garde quand un profil réduit à des points les efface", async () => {
      mocks.fetchProfile.mockResolvedValue({ profile: pointsOnly });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const field = await startTyping(client);
      expect(screen.getByRole("button", { name: "Effacer mon profil" })).toBeTruthy();

      await storeProfile(client, null);
      expect(screen.queryByRole("button", { name: "Effacer mon profil" })).toBeNull();
      expect(field.isConnected).toBe(true);
      expect(field.value).toBe("20");
    });

    it("reprend les valeurs enregistrées quand une hypothèse change", async () => {
      mocks.fetchProfile.mockResolvedValue({ profile: saved });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      await startTyping(client);

      await storeProfile(client, { ...saved, targetMarginPct: 9 });
      expect((screen.getByLabelText("Marge cible") as HTMLInputElement).value).toBe("9");
    });
  });

  it("sur une lecture en échec, n'affiche aucun champ et propose de relancer la lecture", async () => {
    mocks.fetchProfile.mockRejectedValueOnce(new Error("indisponible"));
    mocks.fetchProfile.mockResolvedValueOnce({ profile: saved });
    renderForm();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Votre profil d’investisseur n’a pas pu être chargé.",
    );
    expect(screen.queryByLabelText("Stratégie")).toBeNull();
    expect(screen.queryByLabelText("Apport personnel")).toBeNull();
    expect(screen.queryByRole("button", { name: "Enregistrer mon profil" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Effacer mon profil" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(((await screen.findByLabelText("Stratégie")) as HTMLSelectElement).value).toBe(
      "revendre",
    );
    expect(mocks.fetchProfile).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
