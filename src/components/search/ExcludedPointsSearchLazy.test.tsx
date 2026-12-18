// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  /** Chaque téléchargement du module du filtre : `false` le fait échouer, `true` le laisse aboutir. */
  downloads: [] as Array<(ok: boolean) => void>,
  /** Le profil relu : ses points, ou `null` quand sa lecture a échoué. */
  points: ["occupied"] as string[] | null,
  /** Une lecture du profil est en cours (relecture de fond ou nouvel essai). */
  profileFetching: false,
  retryProfile: vi.fn(),
}));

vi.mock("@/hooks/use-investor-profile", () => ({
  useInvestorProfile: () => ({
    profile: state.points ? { excludedPoints: state.points } : null,
    loading: false,
    failed: state.points === null,
    retry: state.retryProfile,
    retrying: state.profileFetching,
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

/** Compte Analyse « user-1 » par défaut ; `user` donné (même `undefined`) le remplace. */
function Controls(props: { user?: string | null }) {
  const user = "user" in props ? props.user : "user-1";
  return <>{useExcludedPointsSearch(user, () => undefined).controls(undefined)}</>;
}

const retryButton = () => screen.getByRole("button", { name: "Réessayer" }) as HTMLButtonElement;

beforeEach(() => {
  state.downloads = [];
  state.points = ["occupied"];
  state.profileFetching = false;
  state.retryProfile.mockReset();
  writeFilterState({ hide: true, hideUnknownOccupancy: false });
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

// Un compte Analyse dont le profil ou le module n'a pas pu être lu voit l'échec et « Réessayer » à
// la place de l'interrupteur, même sans filtre activé.
describe("filtre non activé, profil ou module non chargé", () => {
  beforeEach(() => writeFilterState({ hide: false, hideUnknownOccupancy: false }));

  it("profil en échec : l'échec et « Réessayer », qui relit le profil", () => {
    state.points = null;
    render(<Controls />);
    expect(screen.getByRole("alert").textContent).toBe(
      "Vos points à écarter n’ont pas pu être chargés.",
    );
    fireEvent.click(retryButton());
    expect(state.retryProfile).toHaveBeenCalledOnce();
    expect(state.downloads).toHaveLength(0);
  });

  it("module non téléchargé pour un compte qui a des points : l'échec et « Réessayer »", async () => {
    render(<Controls />);
    await waitFor(() => expect(state.downloads).toHaveLength(1));
    await act(async () => state.downloads[0](false));
    expect(screen.getByRole("alert").textContent).toBe(
      "Vos points à écarter n’ont pas pu être chargés.",
    );
    expect(retryButton().disabled).toBe(false);
  });

  it("profil relu sans aucun point après « Réessayer » : plus rien", () => {
    state.points = null;
    const { rerender } = render(<Controls />);
    fireEvent.click(retryButton());

    state.points = [];
    rerender(<Controls />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(state.downloads).toHaveLength(0);
  });

  it.each([
    ["visiteur ou compte Découverte", null],
    ["compte et droits pas encore connus", undefined],
  ] as const)("%s : rien, même quand le profil serait illisible", (_, user) => {
    state.points = null;
    render(<Controls user={user} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull();
    expect(state.downloads).toHaveLength(0);
  });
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

  it("profil relu en arrière-plan : « Réessayer » du module reste actif ; inactif pour un profil en échec", async () => {
    const { rerender } = render(<Controls />);
    await waitFor(() => expect(state.downloads).toHaveLength(1));
    await act(async () => state.downloads[0](false));

    state.profileFetching = true;
    rerender(<Controls />);
    expect(retryButton().disabled).toBe(false);

    state.points = null;
    rerender(<Controls />);
    expect(retryButton().disabled).toBe(true);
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

describe("filtre non activé, « Réessayer » réussi", () => {
  it("profil relu avec des points : l'interrupteur à la place de l'échec", async () => {
    writeFilterState({ hide: false, hideUnknownOccupancy: false });
    state.points = null;
    const { rerender } = render(<Controls />);
    fireEvent.click(retryButton());

    state.points = ["occupied"];
    rerender(<Controls />);
    // Le module aboutit, qu'il soit déjà en cache (tests précédents) ou téléchargé ici.
    await waitFor(() => {
      state.downloads.forEach((download) => download(true));
      expect(screen.getByRole("switch")).toBeTruthy();
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
