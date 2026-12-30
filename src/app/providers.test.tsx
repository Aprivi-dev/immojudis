// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const withdrawn = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/withdrawn-sources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/withdrawn-sources")>()),
  loadWithdrawnSourcesOncePerSession: withdrawn.load,
}));

import { QueryClient } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import {
  WITHDRAWN_SOURCES_IDLE_TIMEOUT_MS,
  runWhenBrowserIsIdle,
  useDeferredWithdrawnSources,
} from "./providers";

afterEach(cleanup);

describe("sources retirées : lues au repos du navigateur, pas à chaque chargement", () => {
  afterEach(() => {
    Reflect.deleteProperty(window, "requestIdleCallback");
    Reflect.deleteProperty(window, "cancelIdleCallback");
    vi.useRealTimers();
    withdrawn.load.mockReset();
  });

  it("ne lit rien avant le repos, puis lit une fois ; le démontage annule l'attente", () => {
    withdrawn.load.mockResolvedValue([]);
    const idle: Array<{ callback: () => void; timeout: number | undefined }> = [];
    window.requestIdleCallback = ((callback: () => void, options?: { timeout?: number }) => {
      idle.push({ callback, timeout: options?.timeout });
      return idle.length;
    }) as unknown as typeof window.requestIdleCallback;
    window.cancelIdleCallback = vi.fn();

    const view = renderHook(() => useDeferredWithdrawnSources(new QueryClient()));
    expect(withdrawn.load).not.toHaveBeenCalled();
    expect(idle).toHaveLength(1);
    expect(idle[0].timeout).toBe(WITHDRAWN_SOURCES_IDLE_TIMEOUT_MS);

    idle[0].callback();
    expect(withdrawn.load).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(window.cancelIdleCallback).toHaveBeenCalledTimes(1);
  });

  it("sans requestIdleCallback (Safari), un minuteur court prend le relais", () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const cancel = runWhenBrowserIsIdle(callback, 3_000);
    expect(callback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(callback).toHaveBeenCalledTimes(1);
    cancel();
  });

  it("annule le minuteur de repli si la page se démonte avant", () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    runWhenBrowserIsIdle(callback, 3_000)();
    vi.advanceTimersByTime(5_000);
    expect(callback).not.toHaveBeenCalled();
  });
});
