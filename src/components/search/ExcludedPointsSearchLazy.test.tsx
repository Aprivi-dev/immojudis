// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  /** Chaque téléchargement du module du filtre : `false` le fait échouer, `true` le laisse aboutir. */
  downloads: [] as Array<(ok: boolean) => void>,
}));

vi.mock("@/hooks/use-investor-profile", () => ({
  useInvestorProfile: () => ({
    profile: { excludedPoints: ["occupied"] },
    loading: false,
    failed: false,
    retry: vi.fn(),
    retrying: false,
  }),
}));
// Le module est relu à chaque essai tant qu'il n'a pas abouti (comme un chunk non téléchargé).
vi.mock("./ExcludedPointsSearch", async (importOriginal) => {
  const ok = await new Promise<boolean>((resolve) => state.downloads.push(resolve));
  if (!ok) throw new Error("Chunk indisponible");
  return importOriginal();
});

import { useExcludedPointsSearch } from "./ExcludedPointsSearchLazy";

function Controls() {
  return <>{useExcludedPointsSearch("user-1", () => undefined).controls(undefined)}</>;
}

const retryButton = () => screen.getByRole("button", { name: "Réessayer" }) as HTMLButtonElement;

beforeEach(() => {
  state.downloads = [];
  window.sessionStorage.setItem(
    "immojudis.excluded-points-filter",
    JSON.stringify({ version: 1, hide: true, hideUnknownOccupancy: false }),
  );
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe("filtre retenu, module du filtre non téléchargé", () => {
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
