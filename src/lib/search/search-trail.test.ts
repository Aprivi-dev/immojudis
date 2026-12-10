// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readSearchTrail,
  rememberSearchTrail,
  searchTrailKey,
  searchTrailStep,
} from "./search-trail";

const PAGE = ["a", "b", "c", "d"];

function remember({
  returnTo = "/sales?city=Lyon",
  saleIds = PAGE,
  offset = 0,
  total = 4 as number | null,
} = {}) {
  rememberSearchTrail({ returnTo, saleIds, offset, total });
  return readSearchTrail();
}

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("searchTrailKey", () => {
  it("identifie une recherche du catalogue sans le choix de la carte, paramètres triés", () => {
    expect(searchTrailKey("/sales")).toBe("/sales");
    expect(searchTrailKey("/sales?map=true")).toBe("/sales");
    expect(searchTrailKey("/sales?sort=price_asc&city=Lyon&map=true")).toBe(
      "/sales?city=Lyon&sort=price_asc",
    );
    expect(searchTrailKey("/sales?city=Lyon&page=2")).not.toBe(searchTrailKey("/sales?city=Lyon"));
  });

  it("refuse toute autre page, et une adresse extérieure ou illisible", () => {
    expect(searchTrailKey("/favoris")).toBeUndefined();
    expect(searchTrailKey("/tribunaux/justice-tj-1-93")).toBeUndefined();
    expect(searchTrailKey("https://exemple.test/sales")).toBeUndefined();
    expect(searchTrailKey("//[")).toBeUndefined();
    expect(searchTrailKey("/")).toBeUndefined();
  });
});

describe("searchTrailStep", () => {
  it("donne le rang, le total et les fiches voisines, avec la même origine", () => {
    const raw = remember();
    expect(searchTrailStep(raw, "b", "/sales?city=Lyon")).toEqual({
      position: 2,
      total: 4,
      previousHref: "/sales/a?from=%2Fsales%3Fcity%3DLyon",
      nextHref: "/sales/c?from=%2Fsales%3Fcity%3DLyon",
    });
  });

  it("première vente : pas de précédente ; dernière : pas de suivante", () => {
    const raw = remember();
    const first = searchTrailStep(raw, "a", "/sales?city=Lyon");
    expect(first?.position).toBe(1);
    expect(first?.previousHref).toBeUndefined();
    expect(first?.nextHref).toBe("/sales/b?from=%2Fsales%3Fcity%3DLyon");
    const last = searchTrailStep(raw, "d", "/sales?city=Lyon");
    expect(last?.position).toBe(4);
    expect(last?.previousHref).toBe("/sales/c?from=%2Fsales%3Fcity%3DLyon");
    expect(last?.nextHref).toBeUndefined();
  });

  it("page 2 : rang compté depuis le début de la recherche, arrêt au bout de la page chargée", () => {
    const raw = remember({ returnTo: "/sales?page=2", offset: 24, total: 60 });
    const step = searchTrailStep(raw, "d", "/sales?page=2");
    expect(step).toMatchObject({ position: 28, total: 60 });
    // La 29e vente est sur la page 3, que la liste n'a pas chargée : pas de lien inventé.
    expect(step?.nextHref).toBeUndefined();
    expect(searchTrailStep(raw, "a", "/sales?page=2")?.previousHref).toBeUndefined();
  });

  it("catalogue sans critère : la fiche sans origine s'y retrouve, liens sans ?from=", () => {
    const raw = remember({ returnTo: "/sales" });
    expect(searchTrailStep(raw, "b", undefined)).toMatchObject({
      previousHref: "/sales/a",
      nextHref: "/sales/c",
    });
    expect(searchTrailStep(raw, "b", "/sales")?.position).toBe(2);
  });

  it("fiche ouverte depuis la carte (?map=true) : même liste, l'origine garde la carte", () => {
    const raw = remember({ returnTo: "/sales?city=Lyon" });
    expect(searchTrailStep(raw, "b", "/sales?city=Lyon&map=true")?.nextHref).toBe(
      "/sales/c?from=%2Fsales%3Fcity%3DLyon%26map%3Dtrue",
    );
  });

  it("total inconnu : le rang reste, sans total ; un total plus petit que la page est relevé", () => {
    expect(searchTrailStep(remember({ total: null }), "b", "/sales?city=Lyon")?.total).toBeNull();
    // Liste et total sont lus à part : jamais « 4 sur 3 ».
    expect(searchTrailStep(remember({ total: 3 }), "d", "/sales?city=Lyon")?.total).toBe(4);
  });

  it("liste absente : aucune navigation", () => {
    expect(searchTrailStep(null, "b", "/sales?city=Lyon")).toBeNull();
    expect(searchTrailStep(readSearchTrail(), "b", "/sales?city=Lyon")).toBeNull();
  });

  it("liste périmée : autre recherche, autre origine, vente absente ou valeur illisible", () => {
    const raw = remember({ returnTo: "/sales?city=Lyon" });
    expect(searchTrailStep(raw, "b", "/sales?city=Pau")).toBeNull();
    expect(searchTrailStep(raw, "b", "/sales?city=Lyon&page=2")).toBeNull();
    expect(searchTrailStep(raw, "b", "/favoris")).toBeNull();
    expect(searchTrailStep(raw, "z", "/sales?city=Lyon")).toBeNull();
    expect(searchTrailStep("{pas du json", "b", "/sales?city=Lyon")).toBeNull();
    const parsed = JSON.parse(raw!);
    expect(
      searchTrailStep(JSON.stringify({ ...parsed, version: 0 }), "b", "/sales?city=Lyon"),
    ).toBeNull();
    expect(
      searchTrailStep(JSON.stringify({ ...parsed, saleIds: [1, 2] }), "b", "/sales?city=Lyon"),
    ).toBeNull();
    expect(
      searchTrailStep(JSON.stringify({ ...parsed, offset: -1 }), "b", "/sales?city=Lyon"),
    ).toBeNull();
  });

  it("une seule vente dans la page : rien à parcourir", () => {
    const raw = remember({ saleIds: ["a"], total: 1 });
    expect(searchTrailStep(raw, "a", "/sales?city=Lyon")).toBeNull();
  });

  it("ne garde qu'une recherche : la dernière affichée remplace la précédente", () => {
    remember({ returnTo: "/sales?city=Lyon" });
    const raw = remember({ returnTo: "/sales?city=Pau", saleIds: ["x", "y"] });
    expect(searchTrailStep(raw, "b", "/sales?city=Lyon")).toBeNull();
    expect(searchTrailStep(raw, "x", "/sales?city=Pau")?.nextHref).toBe(
      "/sales/y?from=%2Fsales%3Fcity%3DPau",
    );
  });
});

describe("stockage de l'onglet indisponible", () => {
  it("n'écrit rien et ne lit rien, sans erreur", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(() => remember()).not.toThrow();
    expect(readSearchTrail()).toBeNull();
  });
});
