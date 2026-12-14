// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useViewportWrite } from "./use-viewport-write";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useViewportWrite", () => {
  it("écrit une fois, après le délai, la zone du dernier déplacement seulement", () => {
    const { result } = renderHook(() => useViewportWrite());
    const first = vi.fn();
    const second = vi.fn();
    act(() => {
      result.current.schedule(first);
      vi.advanceTimersByTime(300);
      result.current.schedule(second);
      vi.advanceTimersByTime(600);
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("n'écrit rien après une annulation", () => {
    const { result } = renderHook(() => useViewportWrite());
    const write = vi.fn();
    act(() => {
      result.current.schedule(write);
      result.current.cancel();
      vi.advanceTimersByTime(600);
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("n'écrit rien après un « Retour » ou « Avancer » du navigateur", () => {
    const { result } = renderHook(() => useViewportWrite());
    const write = vi.fn();
    act(() => {
      result.current.schedule(write);
      window.dispatchEvent(new PopStateEvent("popstate"));
      vi.advanceTimersByTime(600);
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("n'écrit rien quand la page se démonte", () => {
    const { result, unmount } = renderHook(() => useViewportWrite());
    const write = vi.fn();
    act(() => result.current.schedule(write));
    unmount();
    vi.advanceTimersByTime(600);
    expect(write).not.toHaveBeenCalled();
  });
});
