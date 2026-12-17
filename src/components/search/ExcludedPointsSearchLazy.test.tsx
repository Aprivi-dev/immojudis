// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  /** Chaque téléchargement du module du filtre : `false` le fait échouer, `true` le laisse aboutir. */
  downloads: [] as Array<(ok: boolean) => void>,
  /** Le profil relu : ses points, ou `null` quand sa lecture a échoué. */
  points: ["occupied"] as string[] | null,
  retryProfile: vi.fn(),
}));

vi.mock("@/hooks/use-investor-profile", () => ({
  useInvestorProfile: () => ({
    profile: state.points ? { excludedPoints: state.points } : null,
    loading: false,
    failed: state.points === null,
    retry: state.retryProfile,
    retrying: false,
  }),
}));
// Le module est relu à chaque essai tant qu'il n'a pas abouti (comme un chunk non téléchargé).
vi.mock("./ExcludedPointsSearch", async (importOriginal) => {
  const ok = await new Promise<boolean>((resolve) => state.downloads.push(resolve));
  if (!ok) throw new Error("Chunk indisponible");
  return importOriginal();
});

import { writeFilterState } from "@/lib/search/excluded-points-filter-state";
import { useExcludedPointsSearch } from "./ExcludedPointsSearchLazy";

function Controls() {
  return <>{useExcludedPointsSearch("user-1", () => undefined).controls(undefined)}</>;
}

const retryButton = () => screen.getByRole("button", { name: "Réessayer" }) as HTMLButtonElement;

beforeEach(() => {
  state.downloads = [];
  state.points = ["occupied"];
  state.retryProfile.mockReset();
  writeFilterState({ hide: true, hideUnknownOccupancy: false });
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe("filtre retenu, module du filtre non téléchargé", () => {
  // Un module téléchargé reste en cache pour les tests suivants : le cas qui aboutit vient en dernier.
  it("profil relu sans aucun point : ni échec ni « Réessayer » laissés en attente", async () => {
    const { rerender } = render(<Controls />);
    await waitFor(() => expect(state.downloads).toHaveLength(1));
    await act(async () => state.downloads[0](false));
    expect(retryButton().disabled).toBe(false);

    state.points = [];
    rerender(<Controls />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull();
  });

  it("profil en échec après le module : « Réessayer » relit le profil et ne reste pas inactif", async () => {
    const { rerender } = render(<Controls />);
    await waitFor(() => expect(state.downloads).toHaveLength(1));
    await act(async () => state.downloads[0](false));

    state.points = null;
    rerender(<Controls />);
    fireEvent.click(retryButton());
    expect(state.retryProfile).toHaveBeenCalledOnce();
    expect(retryButton().disabled).toBe(false);
    expect(state.downloads).toHaveLength(1);
  });

  it("« Réessayer » reste inactif, l'échec affiché, pendant le nouveau téléchargement", async () => {
    render(<Controls />);
    await waitFor(() => expect(state.downloads).toHaveLength(1));
    await act(async () => state.downloads[0](false));
    expect(screen.getByRole("alert").textContent).toBe(
      "Vos points à écarter n’ont pas pu être chargés.",
    );
    expect(retryButton().disabled).toBe(false);

    fireEvent.click(retryButton());
    await waitFor(() => expect(state.downloads).toHaveLength(2));
    expect(screen.getByRole("alert").textContent).toBe(
      "Vos points à écarter n’ont pas pu être chargés.",
    );
    expect(retryButton().disabled).toBe(true);

    await act(async () => state.downloads[1](false));
    expect(retryButton().disabled).toBe(false);

    fireEvent.click(retryButton());
    await waitFor(() => expect(state.downloads).toHaveLength(3));
    await act(async () => state.downloads[2](true));
    expect(await screen.findByRole("switch")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
