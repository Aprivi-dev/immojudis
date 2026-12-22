// @vitest-environment jsdom

import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  error: vi.fn(),
  add: vi.fn(),
  remove: vi.fn(),
  announce: vi.fn(),
  fetchDossier: vi.fn(),
  saveDossier: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.error } }));
vi.mock("@/lib/client-api", () => ({
  addFavoriteSale: mocks.add,
  removeFavoriteSale: mocks.remove,
  fetchFavoriteDossier: mocks.fetchDossier,
  saveFavoriteDossier: mocks.saveDossier,
}));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: vi.fn() }));
vi.mock("@/components/favorite-feedback", () => ({ announceFavoriteAdded: mocks.announce }));

import {
  restoreRemovedFavorite,
  toggleFavoriteSale,
  useFavoriteRemovalConfirmation,
} from "./favorite-removal";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const NO_STEPS = { visite: false, pieces: false, avocat: false, garantie: false };
const EMPTY_DOSSIER = {
  personalStatus: null,
  bidCeilingEur: null,
  userSurfaceM2: null,
  preparationSteps: NO_STEPS,
  visitChecks: {},
};

describe("confirmation du retrait d'un favori", () => {
  function setup(dossier: Record<string, unknown>) {
    mocks.fetchDossier.mockResolvedValue({
      dossier: { saleId: "s2", followed: true, ...EMPTY_DOSSIER, ...dossier },
    });
    let confirmRemoval: (saleId: string) => Promise<boolean> = async () => false;
    function Harness() {
      const confirmation = useFavoriteRemovalConfirmation();
      confirmRemoval = confirmation.confirmRemoval;
      return <>{confirmation.dialog}</>;
    }
    render(<Harness />);
    return () => confirmRemoval("s2");
  }

  it("s'affiche pour une surface saisie seule, et la nomme", async () => {
    const confirm = setup({ userSurfaceM2: 54.5 });
    let answer: Promise<boolean> = Promise.resolve(false);
    act(() => {
      answer = confirm();
    });
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "Retirer ce favori efface aussi votre surface saisie de 54,5 m².",
    );
    act(() => screen.getByRole("button", { name: "Retirer et effacer mon dossier" }).click());
    await expect(answer).resolves.toBe(true);
  });

  it("s'affiche pour des étapes cochées seules, et les compte", async () => {
    const confirm = setup({ preparationSteps: { ...NO_STEPS, visite: true, avocat: true } });
    act(() => void confirm());
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "Retirer ce favori efface aussi vos 2 étapes de préparation cochées.",
    );
  });

  it("s'affiche pour des réponses à la liste de visite seules, et les compte", async () => {
    const confirm = setup({ visitChecks: { humidite: "vu", fissures: "pas_pu_voir" } });
    act(() => void confirm());
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "Retirer ce favori efface aussi vos 2 réponses de « Ma liste pour la visite ».",
    );
  });

  it("nomme tout ce que porte un dossier complet", async () => {
    const confirm = setup({
      personalStatus: "bidding",
      bidCeilingEur: 185_000,
      userSurfaceM2: 54,
      preparationSteps: { ...NO_STEPS, garantie: true },
      visitChecks: { surfaces: "vu" },
    });
    act(() => void confirm());
    const text = (await screen.findByRole("dialog")).textContent?.replace(/\s/g, " ");
    expect(text).toContain(
      "Retirer ce favori efface aussi votre statut « Je prépare mon enchère », votre enchère plafond de 185 000 €, votre surface saisie de 54 m², votre étape de préparation cochée et votre réponse de « Ma liste pour la visite ».",
    );
  });

  it("s'affiche avec une phrase générale quand le dossier ne peut pas être lu", async () => {
    const confirm = setup({});
    mocks.fetchDossier.mockRejectedValue(new Error("boom"));
    act(() => void confirm());
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "Si vous avez enregistré un statut, une enchère plafond, une surface saisie, des étapes cochées ou des réponses à « Ma liste pour la visite » sur cette vente, ils seront effacés avec le favori.",
    );
  });

  it("ne s'affiche pas pour un dossier vide", async () => {
    const confirm = setup({});
    await expect(confirm()).resolves.toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("restoreRemovedFavorite", () => {
  it("recrée le favori puis rétablit les quatre champs par la route du dossier", async () => {
    const steps = { ...NO_STEPS, visite: true, pieces: true };
    mocks.add.mockResolvedValue({ created: true });
    mocks.saveDossier.mockResolvedValue({});
    await restoreRemovedFavorite("s2", {
      personalStatus: "bidding",
      bidCeilingEur: 185_000,
      userSurfaceM2: 54.5,
      preparationSteps: steps,
      visitChecks: {},
    });
    expect(mocks.add).toHaveBeenCalledWith({ data: { saleId: "s2" } });
    // Sans réponse à la liste de visite, une seule écriture.
    expect(mocks.saveDossier).toHaveBeenCalledTimes(1);
    expect(mocks.saveDossier).toHaveBeenCalledWith({
      data: {
        saleId: "s2",
        personalStatus: "bidding",
        bidCeilingEur: 185_000,
        userSurfaceM2: 54.5,
        preparationSteps: steps,
      },
    });
  });

  it("rétablit les réponses de la liste de visite dans une seconde écriture", async () => {
    const visitChecks = { humidite: "vu", bruit_acces: "pas_pu_voir" } as const;
    mocks.add.mockResolvedValue({ created: true });
    mocks.saveDossier.mockResolvedValue({});
    await restoreRemovedFavorite("s2", {
      ...EMPTY_DOSSIER,
      personalStatus: "bidding",
      bidCeilingEur: 185_000,
      visitChecks,
    });
    expect(mocks.saveDossier.mock.calls).toEqual([
      [{ data: { saleId: "s2", personalStatus: "bidding", bidCeilingEur: 185_000 } }],
      [{ data: { saleId: "s2", visitChecks } }],
    ]);
  });

  it("garde le statut et l'enchère plafond rétablis quand les réponses échouent, et dit ce qui manque", async () => {
    const failure = new Error("Service indisponible.");
    mocks.add.mockResolvedValue({ created: true });
    mocks.saveDossier.mockResolvedValueOnce({}).mockRejectedValueOnce(failure);
    const restoring = restoreRemovedFavorite("s2", {
      ...EMPTY_DOSSIER,
      personalStatus: "bidding",
      bidCeilingEur: 185_000,
      visitChecks: { surfaces: "vu", humidite: "vu", fissures: "pas_pu_voir" },
    });
    await expect(restoring).rejects.toThrow(
      /^Le favori et une partie de votre dossier sont rétablis ; vos 3 réponses de « Ma liste pour la visite » n’ont pas pu l’être\.$/,
    );
    await expect(restoring).rejects.toMatchObject({ cause: failure });
    expect(mocks.saveDossier).toHaveBeenCalledTimes(2);
    expect(mocks.saveDossier.mock.calls[0]).toEqual([
      { data: { saleId: "s2", personalStatus: "bidding", bidCeilingEur: 185_000 } },
    ]);
  });

  it("accorde au singulier quand ce qui manque est un seul élément au singulier", async () => {
    mocks.add.mockResolvedValue({ created: true });
    mocks.saveDossier.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("boom"));
    await expect(
      restoreRemovedFavorite("s2", {
        ...EMPTY_DOSSIER,
        personalStatus: "bidding",
        visitChecks: { surfaces: "vu" },
      }),
    ).rejects.toThrow(
      /^Le favori et une partie de votre dossier sont rétablis ; votre réponse de « Ma liste pour la visite » n’a pas pu l’être\.$/,
    );
  });

  it("accorde au pluriel quand plusieurs éléments manquent, même chacun au singulier", async () => {
    mocks.add.mockResolvedValue({ created: true });
    mocks.saveDossier.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({});
    await expect(
      restoreRemovedFavorite("s2", {
        ...EMPTY_DOSSIER,
        personalStatus: "bidding",
        bidCeilingEur: 185_000,
        visitChecks: { surfaces: "vu" },
      }),
    ).rejects.toThrow(
      /^Le favori et une partie de votre dossier sont rétablis ; votre statut « Je prépare mon enchère » et votre enchère plafond de 185\s000\s€ n’ont pas pu l’être\.$/,
    );
  });

  it("dit pourquoi des réponses refusées faute de droit (403) ne sont pas rétablies, sans inviter à les ressaisir", async () => {
    const refusal = Object.assign(
      new Error(
        "L’enregistrement des réponses de la liste de visite demande l’offre Analyse ou cette vente débloquée.",
      ),
      { status: 403 },
    );
    mocks.add.mockResolvedValue({ created: true });
    mocks.saveDossier.mockResolvedValueOnce({}).mockRejectedValueOnce(refusal);
    const restoring = restoreRemovedFavorite("s2", {
      ...EMPTY_DOSSIER,
      personalStatus: "bidding",
      visitChecks: { surfaces: "vu" },
    });
    await expect(restoring).rejects.toThrow(
      /^Le favori et une partie de votre dossier sont rétablis\. Vos réponses de « Ma liste pour la visite » n’ont pas pu être rétablies : leur enregistrement demande l’offre Analyse ou cette vente débloquée\.$/,
    );
    await expect(restoring).rejects.toMatchObject({ cause: refusal });
  });

  it("dit le refus (403) des seules réponses d'un dossier qui n'avait rien d'autre", async () => {
    mocks.add.mockResolvedValue({ created: true });
    mocks.saveDossier.mockRejectedValueOnce(Object.assign(new Error("Réservé."), { status: 403 }));
    await expect(
      restoreRemovedFavorite("s2", { ...EMPTY_DOSSIER, visitChecks: { surfaces: "vu" } }),
    ).rejects.toThrow(
      /^Le favori est rétabli\. Vos réponses de « Ma liste pour la visite » n’ont pas pu être rétablies : leur enregistrement demande l’offre Analyse ou cette vente débloquée\.$/,
    );
  });

  it("rétablit une surface seule sans toucher aux autres champs", async () => {
    mocks.add.mockResolvedValue({ created: true });
    mocks.saveDossier.mockResolvedValue({});
    await restoreRemovedFavorite("s2", { ...EMPTY_DOSSIER, userSurfaceM2: 72 });
    expect(mocks.saveDossier).toHaveBeenCalledWith({ data: { saleId: "s2", userSurfaceM2: 72 } });
  });

  it("n'écrit aucun dossier quand il était vide", async () => {
    mocks.add.mockResolvedValue({ created: true });
    await restoreRemovedFavorite("s2", EMPTY_DOSSIER);
    expect(mocks.add).toHaveBeenCalled();
    expect(mocks.saveDossier).not.toHaveBeenCalled();
  });

  it("ne réécrit pas un dossier quand la vente était déjà remise en favori ailleurs", async () => {
    mocks.add.mockResolvedValue({ created: false });
    await restoreRemovedFavorite("s2", { ...EMPTY_DOSSIER, userSurfaceM2: 72 });
    expect(mocks.add).toHaveBeenCalled();
    expect(mocks.saveDossier).not.toHaveBeenCalled();
  });

  it("dit pourquoi le favori n'est pas revenu, et nomme le dossier perdu", async () => {
    mocks.add.mockRejectedValue(new Error("Vous avez atteint la limite de favoris."));
    await expect(
      restoreRemovedFavorite("s2", { ...EMPTY_DOSSIER, userSurfaceM2: 54.5 }),
    ).rejects.toThrow(
      "Le favori n’a pas pu être rétabli. Vous avez atteint la limite de favoris. Votre dossier (votre surface saisie de 54,5 m²) est effacé.",
    );
    expect(mocks.saveDossier).not.toHaveBeenCalled();
  });

  it("ponctue une raison qui n'en a pas, et ne parle pas d'un dossier vide", async () => {
    mocks.add.mockRejectedValue(new Error("Vous avez atteint la limite de favoris"));
    await expect(restoreRemovedFavorite("s2", EMPTY_DOSSIER)).rejects.toThrow(
      /^Le favori n’a pas pu être rétabli\. Vous avez atteint la limite de favoris\.$/,
    );
  });

  it("dit ce qui n'a pas été rétabli quand l'écriture du dossier échoue", async () => {
    const failure = new Error("boom");
    mocks.add.mockResolvedValue({ created: true });
    mocks.saveDossier.mockRejectedValue(failure);
    const restoring = restoreRemovedFavorite("s2", {
      ...EMPTY_DOSSIER,
      preparationSteps: { ...NO_STEPS, avocat: true },
    });
    await expect(restoring).rejects.toThrow(
      "Le favori est rétabli, mais pas votre dossier (votre étape de préparation cochée). Ressaisissez-le sur la fiche de la vente.",
    );
    await expect(restoring).rejects.toMatchObject({ cause: failure });
  });
});

describe("toggleFavoriteSale", () => {
  const statusKey = ["favorite-status", "user-1", "s2"];
  const searchKey = ["search-favorite-status", "user-1"];
  const run = (queryClient: QueryClient, favorite: boolean, confirm = true) => {
    const onToggled = vi.fn();
    const done = toggleFavoriteSale({
      queryClient,
      userId: "user-1",
      saleId: "s2",
      favorite,
      confirmRemoval: async () => confirm,
      onToggled,
    });
    return { done, onToggled };
  };

  it("ajoute la vente, l'annonce et la met dans la liste des favoris de la recherche", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData([...searchKey, "ids"], ["s1"]);
    queryClient.setQueryData(statusKey, false);
    mocks.add.mockResolvedValue({ plan: { limit: null } });
    const { done, onToggled } = run(queryClient, false);
    await done;
    expect(mocks.add).toHaveBeenCalledWith({ data: { saleId: "s2" } });
    expect(onToggled).toHaveBeenCalledWith(true, null);
    expect(mocks.announce).toHaveBeenCalledWith(queryClient, "user-1", null);
    expect(queryClient.getQueryData([...searchKey, "ids"])).toEqual(["s1", "s2"]);
    expect(queryClient.getQueryData(statusKey)).toBe(true);
  });

  it("retire la vente et rend le dossier emporté ; un retrait refusé ne change rien", async () => {
    const queryClient = new QueryClient();
    const dossier = { personalStatus: "interested", bidCeilingEur: 90_000 };
    mocks.remove.mockResolvedValue({ dossier });
    const removal = run(queryClient, true);
    await removal.done;
    expect(removal.onToggled).toHaveBeenCalledWith(false, dossier);
    expect(queryClient.getQueryData(statusKey)).toBe(false);

    mocks.remove.mockClear();
    const refused = run(queryClient, true, false);
    await refused.done;
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(refused.onToggled).not.toHaveBeenCalled();
  });

  it("dit un échec sans changer l'état affiché", async () => {
    mocks.add.mockRejectedValue(new Error("Vous avez atteint la limite de favoris."));
    const { done, onToggled } = run(new QueryClient(), false);
    await done;
    expect(onToggled).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledWith("Vous avez atteint la limite de favoris.");
  });
});
