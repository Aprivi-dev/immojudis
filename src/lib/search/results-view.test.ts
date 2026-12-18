// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  effectiveResultsView,
  keepCurrentResultsView,
  parseResultsView,
  resultsViewAddress,
  withResultsView,
} from "./results-view";
import {
  RESULTS_VIEW_PARAM,
  canonicalSalesQuery,
  salesSearchSignature,
  salesSearchToUrlRecord,
  validateSalesSearch,
} from "./search-url-state";

afterEach(() => window.history.replaceState(null, "", "/"));

describe("affichage des résultats (cartes / liste / agenda)", () => {
  it("lit « list » et « agenda », garde « table » comme alias et prend les cartes pour toute autre valeur", () => {
    expect(parseResultsView("list")).toBe("list");
    expect(parseResultsView("agenda")).toBe("agenda");
    // Les adresses partagées avant la liste dense (`?view=table`) gardent leur affichage.
    expect(parseResultsView("table")).toBe("list");
    for (const value of [null, undefined, "", "cards", "LIST", "TABLE", "AGENDA", "grid"]) {
      expect(parseResultsView(value)).toBe("cards");
    }
  });

  it("n'écrit dans l'adresse que « list » : les cartes sont le défaut, « table » n'est plus écrit", () => {
    const record = { city: "Lyon", sort: "price_asc" };
    expect(withResultsView(record, "list")).toEqual({ ...record, [RESULTS_VIEW_PARAM]: "list" });
    expect(withResultsView(record, "agenda")[RESULTS_VIEW_PARAM]).toBe("agenda");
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
    // L'agenda est le même à toutes les largeurs.
    expect(effectiveResultsView("agenda", true)).toBe("agenda");
    expect(effectiveResultsView("agenda", false)).toBe("agenda");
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

describe("agenda : la recherche triée par date de vente croissante", () => {
  it("choisir l'agenda pose le tri par date et revient à la page 1, en une seule adresse", () => {
    expect(resultsViewAddress({ city: "Lyon", sort: "price_asc", page: 3 }, "agenda")).toEqual({
      record: expect.objectContaining({
        city: "Lyon",
        sort: "sale_date_asc",
        page: undefined,
        [RESULTS_VIEW_PARAM]: "agenda",
      }),
      sorted: true,
    });
    // Sans tri choisi (pertinence), même chose.
    expect(resultsViewAddress({}, "agenda").record.sort).toBe("sale_date_asc");
  });

  it("déjà trié par date, l'agenda garde la page ; quitter l'agenda garde le tri par date", () => {
    const search = { city: "Lyon", sort: "sale_date_asc", page: 2 } as const;
    expect(resultsViewAddress(search, "agenda")).toEqual({
      record: expect.objectContaining({ sort: "sale_date_asc", page: 2, view: "agenda" }),
      sorted: false,
    });
    for (const view of ["cards", "list"] as const) {
      const { record, sorted } = resultsViewAddress(search, view);
      expect(sorted).toBe(false);
      expect(record.sort).toBe("sale_date_asc");
    }
    expect(resultsViewAddress({ sort: "price_asc" }, "list").record.sort).toBe("price_asc");
  });

  it("une adresse en agenda est lue triée par date, quel que soit son tri ; les autres gardent le leur", () => {
    for (const sort of [undefined, "price_asc", "newest", "relevance", "nimporte"]) {
      expect(validateSalesSearch({ view: "agenda", sort }).sort).toBe("sale_date_asc");
    }
    expect(validateSalesSearch({ view: "list", sort: "price_asc" }).sort).toBe("price_asc");
    expect(validateSalesSearch({ sort: "price_asc" }).sort).toBe("price_asc");
  });

  it("corrige le tri d'une adresse en agenda à l'arrivée, sans toucher au reste", () => {
    const fixed = canonicalSalesQuery(new URLSearchParams("view=agenda&sort=price_asc&city=Pau"));
    expect(fixed?.toString()).toBe("view=agenda&sort=sale_date_asc&city=Pau");
    expect(canonicalSalesQuery(new URLSearchParams("view=agenda"))?.get("sort")).toBe(
      "sale_date_asc",
    );
    expect(canonicalSalesQuery(new URLSearchParams("view=agenda&sort=sale_date_asc"))).toBeNull();
    expect(canonicalSalesQuery(new URLSearchParams("view=list&sort=price_asc"))).toBeNull();
  });
});
