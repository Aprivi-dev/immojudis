// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as queryKeys from "@/lib/query-keys";
import type { ComparedSale } from "@/lib/search/sale-comparison";

const mocks = vi.hoisted(() => ({ plan: vi.fn(), overview: vi.fn(), visits: vi.fn() }));
vi.mock("@/lib/client-billing", () => ({ fetchAccessPlan: mocks.plan }));
vi.mock("@/lib/client-api", () => ({ fetchSaleUnlocksOverview: mocks.overview }));
vi.mock("@/lib/search/compared-visits", () => ({ fetchComparedVisits: mocks.visits }));

import { useComparisonAccount } from "./use-comparison-account";

const tribunal = { id: "a", venueType: "tribunal" } as ComparedSale;
const state = { id: "b", venueType: "state" } as ComparedSale;

function hook(items: ComparedSale[], userId: string | null, unlocks?: object) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (unlocks) client.setQueryData(queryKeys.saleUnlocksOverview(userId), unlocks);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useComparisonAccount(items, userId), { wrapper }).result;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.plan.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
});
afterEach(cleanup);

describe("ce que le compte lit dans le comparateur", () => {
  it("ne donne aucun lecteur à un visiteur", () => {
    expect(hook([tribunal], null).current).toEqual({
      viewer: { kind: "visitor" },
      unlockOffered: false,
    });
    expect(mocks.plan).not.toHaveBeenCalled();
  });

  it("lit les visites avec l'offre du compte, et échoue sans la connaître", async () => {
    const readVisits = async (result: ReturnType<typeof hook>) => {
      await waitFor(() => expect(result.current.viewer).toMatchObject({ kind: "account" }));
      return waitFor(() => {
        const { viewer } = result.current;
        if (viewer.kind !== "account" || !viewer.readVisits) throw new Error("en attente");
        return viewer.readVisits;
      });
    };
    await (
      await readVisits(hook([tribunal], "user-1"))
    )("a");
    expect(mocks.visits).toHaveBeenCalledWith("a", { discovery: true });

    mocks.plan.mockRejectedValue(new Error("503"));
    await expect((await readVisits(hook([tribunal], "user-1")))("a")).rejects.toThrow("503");
  });

  it("propose le déblocage restant d'après la réponse déjà lue, sans la redemander", () => {
    const available = { status: { remaining: 1 }, sales: [] };
    expect(hook([tribunal], "user-1", available).current.unlockOffered).toBe(true);
    expect(hook([state], "user-1", available).current.unlockOffered).toBe(false);
    const unlocked = { status: { remaining: 1 }, sales: [{ id: "a" }] };
    expect(hook([tribunal], "user-1", unlocked).current.unlockOffered).toBe(false);
    expect(hook([tribunal], "user-1").current.unlockOffered).toBe(false);
    expect(mocks.overview).not.toHaveBeenCalled();
  });
});
