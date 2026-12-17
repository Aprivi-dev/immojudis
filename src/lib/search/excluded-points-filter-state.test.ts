// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FILTER_STATE,
  parseFilterState,
  readFilterState,
  subscribeFilterState,
  writeFilterState,
} from "./excluded-points-filter-state";

const KEY = "immojudis.excluded-points-filter";

afterEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("état du filtre des points à écarter, gardé dans l'onglet", () => {
  it("rien de gardé : rien n'est masqué", () => {
    expect(readFilterState()).toEqual({ hide: false, hideUnknownOccupancy: false });
  });

  it("garde deux cases et un numéro de version, dans l'onglet seulement", () => {
    writeFilterState({ hide: true, hideUnknownOccupancy: false });
    expect(JSON.parse(window.sessionStorage.getItem(KEY) ?? "null")).toEqual({
      version: 1,
      hide: true,
      hideUnknownOccupancy: false,
    });
    expect(window.localStorage.length).toBe(0);
    expect(readFilterState()).toEqual({ hide: true, hideUnknownOccupancy: false });
  });

  it("annonce le choix aux écrans abonnés, et relit le même objet tant que rien ne change", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeFilterState(listener);
    writeFilterState({ hide: true, hideUnknownOccupancy: true });
    expect(listener).toHaveBeenCalledOnce();
    expect(readFilterState()).toBe(readFilterState());
    unsubscribe();
    writeFilterState({ hide: false, hideUnknownOccupancy: false });
    expect(listener).toHaveBeenCalledOnce();
  });

  it.each([
    ["illisible", "{pas du json"],
    ["d'une autre forme", "[true, false]"],
    ["sans version", JSON.stringify({ hide: true, hideUnknownOccupancy: true })],
    [
      "d'une version inconnue",
      JSON.stringify({ version: 2, hide: true, hideUnknownOccupancy: true }),
    ],
    [
      "aux cases qui ne sont pas des booléens",
      JSON.stringify({ version: 1, hide: "oui", hideUnknownOccupancy: 1 }),
    ],
    ["nulle", "null"],
  ])("valeur %s : état par défaut", (_case, raw) => {
    expect(parseFilterState(raw)).toEqual(DEFAULT_FILTER_STATE);
    window.sessionStorage.setItem(KEY, raw);
    expect(readFilterState()).toEqual(DEFAULT_FILTER_STATE);
  });

  it("stockage refusé : le choix vaut pour la page, sans erreur", async () => {
    // Module neuf : la valeur gardée pour la page seule ne déborde pas sur les autres tests.
    vi.resetModules();
    const state = await import("./excluded-points-filter-state");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    expect(() => state.writeFilterState({ hide: true, hideUnknownOccupancy: false })).not.toThrow();
    expect(state.readFilterState()).toEqual({ hide: true, hideUnknownOccupancy: false });
  });
});
