// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Comme Next, l'adresse retrouvée par « Retour » passe dans `useSearchParams`. */
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    window.addEventListener("popstate", listener);
    return () => window.removeEventListener("popstate", listener);
  };
  return {
    useSearchParams: () =>
      new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search)),
  };
});

import { usePageQuery, writeAddressNow } from "./page-address";
import type { HistoryMode } from "./search-page-state";
import { useMobileMap } from "./use-mobile-map";
import { usePageWindow } from "./use-page-window";

const ZONE = "/sales?map=true&bbox=1";

const address = () => window.location.pathname + window.location.search;
const settle = () =>
  act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
async function travel(step: -1 | 1) {
  act(() => window.history.go(step));
  await settle();
}

const write = ({ map }: { map?: boolean }, mode?: HistoryMode) =>
  writeAddressNow(map ? "/sales?map=true" : "/sales", mode ?? "replace");

function openPage(applyPending = () => undefined as void) {
  const { result, unmount } = renderHook(() => {
    const map = new URLSearchParams(usePageQuery()).get("map") === "true";
    return useMobileMap(map, write, applyPending);
  });
  return {
    unmount,
    isOpen: () => result.current.open,
    openMap: () => act(() => result.current.openMap()),
    closeMap: async () => {
      act(() => result.current.closeMap());
      await settle();
    },
  };
}
const choose = (url: string) => act(() => writeAddressNow(url, "replace"));

/** Une fiche ouverte depuis la carte, puis « Retour » : la page est remontée. */
async function visitListing(page: ReturnType<typeof openPage>) {
  window.history.pushState(null, "", "/sales/fiche");
  page.unmount();
  await travel(-1);
  return openPage();
}

beforeEach(() => {
  window.history.replaceState(null, "", "/offres");
  window.history.pushState(null, "", "/sales");
});
afterEach(cleanup);

describe.each([
  ["page restée ouverte", false],
  ["après une fiche et « Retour »", true],
])("useMobileMap, %s", (_, throughListing) => {
  async function openedMap(chosen?: string) {
    const page = openPage();
    page.openMap();
    if (chosen) choose(chosen);
    return throughListing ? visitListing(page) : page;
  }

  it("« Liste » sans critère choisi défait l'entrée", async () => {
    const page = await openedMap();
    expect(page.isOpen()).toBe(true);
    await page.closeMap();
    expect(address()).toBe("/sales");
    await travel(-1);
    expect(address()).toBe("/offres");
  });

  it("« Liste » garde le critère choisi sur la carte, « Retour » le défait", async () => {
    const page = await openedMap(ZONE);
    await page.closeMap();
    expect(page.isOpen()).toBe(false);
    expect(address()).toBe("/sales?bbox=1");
    await travel(-1);
    expect(address()).toBe("/sales");
    await travel(-1);
    expect(address()).toBe("/offres");
  });

  it("« Retour » referme la carte et garde le critère, un autre « Retour » le défait", async () => {
    const page = await openedMap(ZONE);
    await travel(-1);
    expect(page.isOpen()).toBe(false);
    expect(address()).toBe("/sales?bbox=1");
    await travel(-1);
    expect(address()).toBe("/sales");
  });

  it("« Retour » sans critère choisi referme la carte", async () => {
    const page = await openedMap();
    await travel(-1);
    expect(page.isOpen()).toBe(false);
    expect(address()).toBe("/sales");
  });
});

describe("useMobileMap", () => {
  it("un critère d'avant la carte, retiré sur elle, le reste à la fermeture", async () => {
    window.history.replaceState(null, "", "/sales?bbox=1");
    const page = openPage();
    page.openMap();
    choose("/sales?map=true&sort=recent");
    await page.closeMap();
    expect(address()).toBe("/sales?sort=recent");
    await travel(-1);
    expect(address()).toBe("/sales?bbox=1");
  });

  it("un critère choisi puis retiré : l'entrée est défaite", async () => {
    const page = openPage();
    page.openMap();
    choose(ZONE);
    choose("/sales?map=true");
    await page.closeMap();
    await travel(-1);
    expect(address()).toBe("/offres");
  });

  it("« Liste » applique le critère en attente avant de refermer", async () => {
    const page = openPage(() => writeAddressNow(ZONE, "replace"));
    page.openMap();
    await page.closeMap();
    expect(address()).toBe("/sales?bbox=1");
  });

  it("une adresse ouverte sur la carte se referme sans quitter la page, critères gardés", async () => {
    window.history.replaceState(null, "", ZONE);
    const page = openPage();
    await page.closeMap();
    expect(address()).toBe("/sales?bbox=1");
    await travel(-1);
    expect(address()).toBe("/offres");
  });

  it("« Avancer » vers la fiche n'ajoute aucune entrée", async () => {
    const page = await (async () => {
      const first = openPage();
      first.openMap();
      choose(ZONE);
      return visitListing(first);
    })();
    const pushState = vi.spyOn(window.history, "pushState");
    await travel(1);
    expect(pushState).not.toHaveBeenCalled();
    expect(address()).toBe("/sales/fiche");
    pushState.mockRestore();
    page.unmount();
  });

  it("écran devenu large, carte ouverte : « Retour » rend l'adresse d'avant, sans rien ajouter", async () => {
    const { result, rerender } = renderHook(
      ({ desktop }) => useMobileMap(!desktop, write, () => undefined),
      { initialProps: { desktop: false } },
    );
    act(() => result.current.openMap());
    choose(ZONE);
    rerender({ desktop: true });
    await travel(-1);
    expect(address()).toBe("/sales");
  });

  it("une adresse réécrite sans la carte ne garde pas la marque : la carte se rouvre", () => {
    const page = openPage();
    page.openMap();
    choose("/sales");
    expect(page.isOpen()).toBe(false);
    page.openMap();
    expect(page.isOpen()).toBe(true);
  });

  it("un critère choisi dans une fenêtre efface la marque de la fenêtre", () => {
    const page = renderHook(() => usePageWindow<"filters">(true, () => undefined));
    act(() => page.result.current.openWindow("filters"));
    expect(window.history.state.pageWindow).toBeTruthy();
    act(() => page.result.current.writePageAddress("/sales?city=Lyon", "replace"));
    expect(window.history.state).toBeNull();
  });
});
