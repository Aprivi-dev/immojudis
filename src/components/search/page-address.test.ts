// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(router.query) }));

import { usePageQuery, writeAddressNow } from "./page-address";

afterEach(() => {
  router.query = "";
  window.history.replaceState(null, "", "/");
});

describe("usePageQuery", () => {
  it("rend aussitôt l'adresse écrite, puis « Retour », même avant que le routeur ait suivi", async () => {
    window.history.replaceState(null, "", "/sales");
    const { result } = renderHook(() => usePageQuery());
    act(() => writeAddressNow("/sales?map=true", "push"));
    expect(result.current).toBe("map=true");

    // Le routeur n'a rien rendu entre l'écriture et « Retour » : lui seul ne prévient pas la page.
    const back = new Promise((resolve) => window.addEventListener("popstate", resolve));
    await act(async () => {
      window.history.back();
      await back;
    });
    expect(window.location.search).toBe("");
    expect(result.current).toBe("");
  });
});
