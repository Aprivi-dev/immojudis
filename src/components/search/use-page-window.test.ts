// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));

import { usePageWindow } from "./use-page-window";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

const openPage = () => renderHook(() => usePageWindow<"comparison">(true, () => undefined));

/** « Retour » du navigateur, et ce que la page fait ensuite de son côté. */
async function goBack() {
  await act(async () => {
    window.history.back();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

describe("usePageWindow : page quittée fenêtre ouverte, puis « Retour »", () => {
  it("un seul « Retour » de plus quitte la page : l'entrée de la fenêtre est défaite", async () => {
    window.history.replaceState(null, "", "/offres");
    window.history.pushState(null, "", "/sales");
    const first = openPage();
    act(() => first.result.current.openWindow("comparison"));
    window.history.pushState(null, "", "/login");
    first.unmount();

    await goBack();
    const second = openPage();
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
    expect(window.location.pathname).toBe("/sales");
    expect(second.result.current.openedWindow).toBeNull();

    await goBack();
    expect(window.location.pathname).toBe("/offres");
  });

  it("garde l'entrée quand des critères ont été choisis dans la fenêtre : « Retour » les défait", async () => {
    window.history.replaceState(null, "", "/sales");
    const first = openPage();
    act(() => first.result.current.openWindow("comparison"));
    act(() => first.result.current.writePageAddress("/sales?city=Pau", "replace"));
    window.history.pushState(null, "", "/login");
    first.unmount();

    await goBack();
    openPage();
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
    expect(window.location.search).toBe("?city=Pau");
    await goBack();
    expect(window.location.search).toBe("");
  });

  it("rouvre une fenêtre sur l'entrée retrouvée par « Avancer » sans en ajouter une", async () => {
    window.history.replaceState(null, "", "/sales");
    const page = openPage();
    act(() => page.result.current.openWindow("comparison"));
    await goBack();
    await act(async () => {
      window.history.forward();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(page.result.current.openedWindow).toBeNull();

    const pushState = vi.spyOn(window.history, "pushState");
    act(() => page.result.current.openWindow("comparison"));
    expect(pushState).not.toHaveBeenCalled();
    await goBack();
    expect(page.result.current.openedWindow).toBeNull();
    expect(window.history.state?.pageWindow).toBeUndefined();
    pushState.mockRestore();
  });
});
