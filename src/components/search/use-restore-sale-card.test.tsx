// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ scroll: vi.fn() }));
vi.mock("./scroll-to-sale-card", () => ({ scrollToSaleCard: mocks.scroll }));

import { saleCardIdFromHash, useRestoreSaleCard } from "./use-restore-sale-card";

beforeEach(() => mocks.scroll.mockReset());
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("saleCardIdFromHash", () => {
  it("lit l'identifiant de la carte dans l'ancre", () => {
    expect(saleCardIdFromHash("#sale-card-abc-123")).toBe("abc-123");
    expect(saleCardIdFromHash("sale-card-abc%20x")).toBe("abc x");
  });

  it("ignore une autre ancre, une ancre vide ou mal encodée", () => {
    expect(saleCardIdFromHash("")).toBeNull();
    expect(saleCardIdFromHash("#sales-results")).toBeNull();
    expect(saleCardIdFromHash("#sale-card-")).toBeNull();
    expect(saleCardIdFromHash("#sale-card-%E0%A4%A")).toBeNull();
  });
});

describe("useRestoreSaleCard", () => {
  it("défile d'un coup jusqu'à la carte une fois la liste affichée, une seule fois", () => {
    window.history.replaceState(null, "", "/sales?city=Lyon#sale-card-abc-123");
    const { rerender } = renderHook(({ ready }) => useRestoreSaleCard(ready), {
      initialProps: { ready: false },
    });
    expect(mocks.scroll).not.toHaveBeenCalled();

    rerender({ ready: true });
    expect(mocks.scroll).toHaveBeenCalledWith("abc-123", { behavior: "instant" });

    rerender({ ready: false });
    rerender({ ready: true });
    expect(mocks.scroll).toHaveBeenCalledTimes(1);
  });

  it("arrivée sur la fin de la liste (#sales-pagination) : défile jusqu'à sa dernière vente, une fois", () => {
    window.history.replaceState(null, "", "/sales?page=2#sales-pagination");
    const results = document.createElement("section");
    results.id = "sales-results";
    results.innerHTML = '<a id="sale-card-first"></a><a id="sale-card-last"></a>';
    document.body.appendChild(results);
    try {
      const { rerender } = renderHook(({ ready }) => useRestoreSaleCard(ready), {
        initialProps: { ready: false },
      });
      expect(mocks.scroll).not.toHaveBeenCalled();
      rerender({ ready: true });
      expect(mocks.scroll).toHaveBeenCalledWith("last", { behavior: "instant" });
      rerender({ ready: false });
      rerender({ ready: true });
      expect(mocks.scroll).toHaveBeenCalledTimes(1);
    } finally {
      results.remove();
    }
  });

  it("attend que la vue affichée ait ses ventes (gabarit d'une vue chargée à la demande)", async () => {
    window.history.replaceState(null, "", "/sales?view=list#sale-card-abc-123");
    const results = document.createElement("section");
    results.id = "sales-results";
    results.innerHTML = '<div data-testid="compact-results-loading"></div>';
    document.body.appendChild(results);
    try {
      renderHook(() => useRestoreSaleCard(true));
      expect(mocks.scroll).not.toHaveBeenCalled();
      results.innerHTML = '<ul><li><a id="sale-card-abc-123"></a></li></ul>';
      await waitFor(() => expect(mocks.scroll).toHaveBeenCalledTimes(1));
      expect(mocks.scroll).toHaveBeenCalledWith("abc-123", { behavior: "instant" });
      results.innerHTML = '<table><tr><td><a id="sale-card-abc-123"></a></td></tr></table>';
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mocks.scroll).toHaveBeenCalledTimes(1);
    } finally {
      results.remove();
    }
  });

  it("ne fait rien sans ancre de carte dans l'adresse", () => {
    window.history.replaceState(null, "", "/sales?city=Lyon");
    renderHook(() => useRestoreSaleCard(true));
    expect(mocks.scroll).not.toHaveBeenCalled();
  });
});
