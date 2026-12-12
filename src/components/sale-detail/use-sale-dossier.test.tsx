// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyFavoriteDossier, type FavoriteDossier } from "@/lib/favorite-dossier-shared";
import * as queryKeys from "@/lib/query-keys";
import type { VisitChecks } from "@/lib/visit-checks";
import { useSaleDossier } from "./use-sale-dossier";

const mocks = vi.hoisted(() => ({
  fetchDossier: vi.fn(),
  saveDossier: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "user-1" }, loading: false }),
}));
vi.mock("@/lib/client-api", () => ({
  fetchFavoriteDossier: mocks.fetchDossier,
  saveFavoriteDossier: mocks.saveDossier,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: mocks.toastError } }));

const SALE_ID = "sale-1";
const STEPS = { visite: true, pieces: false, avocat: false, garantie: false };

function stored(overrides: Partial<FavoriteDossier> = {}): { dossier: FavoriteDossier } {
  return {
    dossier: {
      ...emptyFavoriteDossier(SALE_ID),
      followed: true,
      bidCeilingEur: 150_000,
      preparationSteps: STEPS,
      visitChecks: { electricite: "vu" },
      ...overrides,
    },
  };
}

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useSaleDossier(SALE_ID), { wrapper });
  const cached = () =>
    client.getQueryData<{ dossier: FavoriteDossier }>(queryKeys.favoriteDossier("user-1", SALE_ID))
      ?.dossier;
  return { hook, cached };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useSaleDossier : réponses de « Ma liste pour la visite »", () => {
  it("pose les réponses dans le dossier dès l'envoi, sans toucher aux autres champs", async () => {
    mocks.fetchDossier.mockResolvedValue(stored());
    let done: (value: unknown) => void = () => undefined;
    mocks.saveDossier.mockImplementation(() => new Promise((resolve) => (done = resolve)));
    const { hook, cached } = setup();
    await waitFor(() => expect(hook.result.current.dossier).not.toBeNull());

    act(() => hook.result.current.save.mutate({ visitChecks: { surfaces: "pas_pu_voir" } }));
    await waitFor(() => expect(cached()?.visitChecks).toEqual({ surfaces: "pas_pu_voir" }));
    expect(cached()?.preparationSteps).toEqual(STEPS);
    expect(cached()?.bidCeilingEur).toBe(150_000);
    expect(mocks.saveDossier).toHaveBeenCalledWith({
      data: { saleId: SALE_ID, visitChecks: { surfaces: "pas_pu_voir" } },
    });

    done(stored({ visitChecks: { surfaces: "pas_pu_voir" } }));
    await waitFor(() => expect(hook.result.current.save.isPending).toBe(false));
    expect(cached()?.visitChecks).toEqual({ surfaces: "pas_pu_voir" });
  });

  it("la réponse d'une ligne part des réponses du dossier au moment de l'envoi", async () => {
    mocks.fetchDossier.mockResolvedValue(stored());
    const answers: Array<(value: unknown) => void> = [];
    mocks.saveDossier.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const { hook, cached } = setup();
    await waitFor(() => expect(hook.result.current.dossier).not.toBeNull());

    // Deux lignes coup sur coup, puis le retrait de la réponse d'une troisième.
    act(() => {
      hook.result.current.save.mutate({ visitCheck: { key: "surfaces", value: "vu" } });
      hook.result.current.save.mutate({ visitCheck: { key: "humidite", value: "pas_pu_voir" } });
      hook.result.current.save.mutate({ visitCheck: { key: "electricite" } });
    });
    const all: VisitChecks = { surfaces: "vu", humidite: "pas_pu_voir" };
    expect(cached()?.visitChecks).toEqual(all);
    await waitFor(() => expect(mocks.saveDossier).toHaveBeenCalledTimes(1));
    // Un envoi à la fois : chacun lit le dossier quand il part, toutes les réponses posées y sont.
    for (const call of [1, 2, 3]) {
      expect(mocks.saveDossier).toHaveBeenCalledTimes(call);
      expect(mocks.saveDossier).toHaveBeenLastCalledWith({
        data: { saleId: SALE_ID, visitChecks: all },
      });
      answers[call - 1](stored({ visitChecks: all }));
      if (call < 3) await waitFor(() => expect(mocks.saveDossier).toHaveBeenCalledTimes(call + 1));
    }
    await waitFor(() => expect(hook.result.current.save.isPending).toBe(false));
    expect(cached()?.visitChecks).toEqual(all);
    expect(cached()?.preparationSteps).toEqual(STEPS);
  });

  it("{} efface toutes les réponses dès l'envoi", async () => {
    mocks.fetchDossier.mockResolvedValue(stored());
    mocks.saveDossier.mockImplementation(() => new Promise(() => undefined));
    const { hook, cached } = setup();
    await waitFor(() => expect(hook.result.current.dossier).not.toBeNull());

    act(() => hook.result.current.save.mutate({ visitChecks: {} }));
    await waitFor(() => expect(cached()?.visitChecks).toEqual({}));
  });

  it("un échec remet les réponses d'avant, relit le dossier et le dit", async () => {
    mocks.fetchDossier.mockResolvedValue(stored());
    let fail: (error: unknown) => void = () => undefined;
    mocks.saveDossier.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    const { hook, cached } = setup();
    await waitFor(() => expect(hook.result.current.dossier).not.toBeNull());

    act(() => hook.result.current.save.mutate({ visitChecks: { surfaces: "vu" } }));
    await waitFor(() => expect(cached()?.visitChecks).toEqual({ surfaces: "vu" }));
    fail(Object.assign(new Error("Refusé par le serveur."), { status: 403, code: "FORBIDDEN" }));

    await waitFor(() => expect(cached()?.visitChecks).toEqual({ electricite: "vu" }));
    await waitFor(() => expect(mocks.fetchDossier).toHaveBeenCalledTimes(2));
    expect(mocks.toastError).toHaveBeenCalledWith("Refusé par le serveur.");
  });
});
