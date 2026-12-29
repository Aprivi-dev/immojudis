import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));

let readLaunchOfferState: (typeof import("@/lib/launch-offer.server"))["readLaunchOfferState"];
const isActive = async (now?: number) => (await readLaunchOfferState(now)).active;

describe("état de l'offre de lancement côté serveur", () => {
  beforeEach(async () => {
    // Un module neuf à chaque test : la lecture gardée en mémoire ne passe pas de l'un à l'autre.
    vi.resetModules();
    ({ readLaunchOfferState } = await import("@/lib/launch-offer.server"));
    mocks.rpc.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("lit l'état dans la base par le RPC, sans variable d'environnement", async () => {
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    await expect(isActive()).resolves.toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("get_launch_offer_status");
  });

  it("garde la lecture 30 s, puis la relit : une coupure se voit en moins d'une minute", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: true, error: null });
    const start = Date.now();
    await expect(isActive(start)).resolves.toBe(true);
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    await expect(isActive(start + 29_000)).resolves.toBe(true);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    await expect(isActive(start + 31_000)).resolves.toBe(false);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it("partage une lecture en cours entre appels simultanés", async () => {
    let release: (value: { data: boolean; error: null }) => void = () => undefined;
    mocks.rpc.mockReturnValue(new Promise((resolve) => (release = resolve)));
    const reads = [isActive(), isActive(), isActive()];
    release({ data: true, error: null });
    await expect(Promise.all(reads)).resolves.toEqual([true, true, true]);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("reste fermée si la base ne répond pas, et retente vite", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: new Error("base indisponible") });
    const start = Date.now();
    await expect(isActive(start)).resolves.toBe(false);
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    await expect(isActive(start + 1_000)).resolves.toBe(false);
    await expect(isActive(start + 6_000)).resolves.toBe(true);
  });

  it("signale une valeur issue d'une erreur, et pas une valeur lue dans la base", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: new Error("base indisponible") });
    const start = Date.now();
    await expect(readLaunchOfferState(start)).resolves.toEqual({ active: false, degraded: true });
    // Pendant les 5 s de retente, la valeur d'erreur reste signalée.
    await expect(readLaunchOfferState(start + 1_000)).resolves.toEqual({
      active: false,
      degraded: true,
    });
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    await expect(readLaunchOfferState(start + 6_000)).resolves.toEqual({
      active: false,
      degraded: false,
    });
  });

  it("ne traite que `true` comme une offre active", async () => {
    mocks.rpc.mockResolvedValue({ data: "true", error: null });
    await expect(isActive()).resolves.toBe(false);
  });
});
