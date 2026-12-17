// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  RESULTS_VIEW_PARAM,
  effectiveResultsView,
  keepCurrentResultsView,
  parseResultsView,
  withResultsView,
} from "./results-view";
import {
  salesSearchSignature,
  salesSearchToUrlRecord,
  validateSalesSearch,
} from "./search-url-state";

afterEach(() => window.history.replaceState(null, "", "/"));

describe("affichage des résultats (cartes / liste)", () => {
  it("lit « list », garde « table » comme alias et prend les cartes pour toute autre valeur", () => {
    expect(parseResultsView("list")).toBe("list");
    // Les adresses partagées avant la liste dense (`?view=table`) gardent leur affichage.
    expect(parseResultsView("table")).toBe("list");
    for (const value of [null, undefined, "", "cards", "LIST", "TABLE", "agenda", "grid"]) {
      expect(parseResultsView(value)).toBe("cards");
    }
  });

  it("n'écrit dans l'adresse que « list » : les cartes sont le défaut, « table » n'est plus écrit", () => {
    const record = { city: "Lyon", sort: "price_asc" };
    expect(withResultsView(record, "list")).toEqual({ ...record, [RESULTS_VIEW_PARAM]: "list" });
    expect(withResultsView(record, "cards")[RESULTS_VIEW_PARAM]).toBeUndefined();
    // Une adresse déjà en liste repasse aux cartes en effaçant le paramètre.
    expect(withResultsView({ ...record, view: "list" }, "cards").view).toBeUndefined();
    // Une ancienne adresse en tableau, relue puis réécrite, dit « list ».
    expect(withResultsView({ ...record, view: "table" }, parseResultsView("table")).view).toBe(
      "list",
    );
  });

  it("rend la liste en tableau sur écran large, en liste dense en dessous", () => {
    expect(effectiveResultsView("list", true)).toBe("table");
    expect(effectiveResultsView("list", false)).toBe("dense");
    expect(effectiveResultsView("cards", true)).toBe("cards");
    expect(effectiveResultsView("cards", false)).toBe("cards");
  });

  it("garde l'affichage de l'adresse courante quand un filtre ou le tri change", () => {
    window.history.replaceState(null, "", "/sales?city=Lyon&view=list");
    expect(keepCurrentResultsView({ city: "Pau", sort: "date_asc" })).toEqual({
      city: "Pau",
      sort: "date_asc",
      [RESULTS_VIEW_PARAM]: "list",
    });
    window.history.replaceState(null, "", "/sales?view=table");
    expect(keepCurrentResultsView({ city: "Pau" })[RESULTS_VIEW_PARAM]).toBe("list");
    window.history.replaceState(null, "", "/sales?city=Lyon");
    expect(keepCurrentResultsView({ city: "Pau" })[RESULTS_VIEW_PARAM]).toBeUndefined();
  });

  it("reste hors des critères : même recherche, même signature, même export", () => {
    for (const view of ["list", "table"]) {
      const withView = validateSalesSearch({ city: "Lyon", view });
      const without = validateSalesSearch({ city: "Lyon" });
      expect(salesSearchSignature(withView)).toBe(salesSearchSignature(without));
      expect(salesSearchToUrlRecord(withView)).not.toHaveProperty(RESULTS_VIEW_PARAM);
      expect(salesSearchSignature(validateSalesSearch({ view }))).toBe(salesSearchSignature({}));
    }
  });
});
