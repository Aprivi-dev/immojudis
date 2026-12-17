// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseSearchTrail,
  readSearchTrail,
  rememberSearchTrail,
  searchTrailKey,
  searchTrailStep,
} from "./search-trail";

/** Identifiants de vente : des UUID, seule forme gardée (voir `parseSearchTrail`). */
const saleId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B, C, D] = [1, 2, 3, 4].map(saleId);
const Z = saleId(26);
const PAGE = [A, B, C, D];

function remember({
  returnTo = "/sales?city=Lyon",
  saleIds = PAGE,
  offset = 0,
  total = 4 as number | null,
} = {}) {
  rememberSearchTrail({ returnTo, saleIds, offset, total });
  return readSearchTrail();
}

/** La place d'une fiche dans la liste brute, comme la lit le bandeau. */
function stepOf(raw: string | null, id: string, returnTo: string | undefined) {
  return searchTrailStep(parseSearchTrail(raw), id, returnTo);
}

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("searchTrailKey", () => {
  it("identifie une recherche du catalogue sans le choix de la carte, paramètres triés", () => {
    expect(searchTrailKey("/sales")).toBeDefined();
    expect(searchTrailKey("/sales?map=true")).toBe(searchTrailKey("/sales"));
    expect(searchTrailKey("/sales?sort=price_asc&city=Lyon&map=true")).toBe(
      searchTrailKey("/sales?city=Lyon&sort=price_asc"),
    );
    expect(searchTrailKey("/sales?city=Lyon&page=2")).not.toBe(searchTrailKey("/sales?city=Lyon"));
  });

  it("suit la règle des requêtes de /sales : alias, page 1, paramètres hors recherche", () => {
    expect(searchTrailKey("/sales?q=maison")).toBe(searchTrailKey("/sales?query=maison"));
    expect(searchTrailKey("/sales?city=Lyon&page=1")).toBe(searchTrailKey("/sales?city=Lyon"));
    expect(searchTrailKey("/sales?city=Lyon&view=table&utm_source=x")).toBe(
      searchTrailKey("/sales?city=Lyon"),
    );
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
    expect(stepOf(raw, B, "/sales?city=Lyon")).toEqual({
      position: 2,
      total: 4,
      previousHref: `/sales/${A}?from=%2Fsales%3Fcity%3DLyon`,
      nextHref: `/sales/${C}?from=%2Fsales%3Fcity%3DLyon`,
    });
  });

  it("première vente : pas de précédente ; dernière : pas de suivante", () => {
    const raw = remember();
    const first = stepOf(raw, A, "/sales?city=Lyon");
    expect(first?.position).toBe(1);
    expect(first?.previousHref).toBeUndefined();
    expect(first?.nextHref).toBe(`/sales/${B}?from=%2Fsales%3Fcity%3DLyon`);
    const last = stepOf(raw, D, "/sales?city=Lyon");
    expect(last?.position).toBe(4);
    expect(last?.previousHref).toBe(`/sales/${C}?from=%2Fsales%3Fcity%3DLyon`);
    expect(last?.nextHref).toBeUndefined();
    // Vrais bouts de la recherche : aucune autre page de résultats.
    expect(first?.previousPageHref).toBeUndefined();
    expect(last?.nextPageHref).toBeUndefined();
  });

  it("page 2 : rang compté depuis le début de la recherche, arrêt au bout de la page chargée", () => {
    const raw = remember({ returnTo: "/sales?page=2", offset: 24, total: 60 });
    const step = stepOf(raw, D, "/sales?page=2");
    expect(step).toMatchObject({ position: 28, total: 60 });
    // La 29e vente est sur la page 3, que la liste n'a pas chargée : pas de fiche inventée.
    expect(step?.nextHref).toBeUndefined();
    expect(stepOf(raw, A, "/sales?page=2")?.previousHref).toBeUndefined();
  });

  it("bout de page : mène à la page de résultats suivante ou précédente de la recherche", () => {
    const origin = "/sales?city=Lyon&page=2";
    const raw = remember({ returnTo: origin, offset: 24, total: 60 });
    // Début de la page 3, à la place de la 29e vente qui n'est pas dans la liste.
    expect(stepOf(raw, D, origin)?.nextPageHref).toBe("/sales?city=Lyon&page=3#sales-results");
    // Fin de la page 1 (sans `page=1`), là où était la 24e vente.
    expect(stepOf(raw, A, origin)?.previousPageHref).toBe("/sales?city=Lyon#sales-pagination");
    // Au milieu de la page, seules les fiches voisines.
    expect(stepOf(raw, B, origin)).toMatchObject({
      previousPageHref: undefined,
      nextPageHref: undefined,
    });
  });

  it("bout de page : garde la carte et la liste, sans répéter les critères ignorés", () => {
    const origin = "/sales?view=list&city=Lyon&map=true&utm_source=x";
    const raw = remember({ returnTo: origin, total: 60 });
    expect(stepOf(raw, D, origin)?.nextPageHref).toBe(
      "/sales?city=Lyon&page=2&map=true&view=list#sales-results",
    );
    // Une ancienne adresse en tableau mène à la page suivante en liste.
    const legacy = "/sales?view=table&city=Lyon";
    expect(stepOf(remember({ returnTo: legacy, total: 60 }), D, legacy)?.nextPageHref).toBe(
      "/sales?city=Lyon&page=2&view=list#sales-results",
    );
  });

  it("dernière page de la recherche : la suivante reste grisée", () => {
    const origin = "/sales?page=3";
    const raw = remember({ returnTo: origin, offset: 48, total: 52 });
    const last = stepOf(raw, D, origin);
    expect(last).toMatchObject({ position: 52, total: 52 });
    expect(last?.nextPageHref).toBeUndefined();
    expect(stepOf(raw, A, origin)?.previousPageHref).toBe("/sales?page=2#sales-pagination");
  });

  it("total inconnu : pas de page suivante supposée, la précédente reste", () => {
    const origin = "/sales?page=2";
    const raw = remember({ returnTo: origin, offset: 24, total: null });
    expect(stepOf(raw, D, origin)?.nextPageHref).toBeUndefined();
    expect(stepOf(raw, A, origin)?.previousPageHref).toBe("/sales#sales-pagination");
  });

  it("une seule vente sur une page qui n'est pas la première : la page précédente suffit", () => {
    const raw = remember({ returnTo: "/sales?page=3", saleIds: [A], offset: 48, total: 49 });
    expect(stepOf(raw, A, "/sales?page=3")).toMatchObject({
      position: 49,
      previousPageHref: "/sales?page=2#sales-pagination",
    });
  });

  it("catalogue sans critère : la fiche sans origine s'y retrouve, liens sans ?from=", () => {
    const raw = remember({ returnTo: "/sales" });
    expect(stepOf(raw, B, undefined)).toMatchObject({
      previousHref: `/sales/${A}`,
      nextHref: `/sales/${C}`,
    });
    expect(stepOf(raw, B, "/sales")?.position).toBe(2);
  });

  it("fiche ouverte depuis la carte (?map=true) : même liste, l'origine garde la carte", () => {
    const raw = remember({ returnTo: "/sales?city=Lyon" });
    expect(stepOf(raw, B, "/sales?city=Lyon&map=true")?.nextHref).toBe(
      `/sales/${C}?from=%2Fsales%3Fcity%3DLyon%26map%3Dtrue`,
    );
  });

  it("total inconnu : le rang reste, sans total ; un total plus petit que la page est relevé", () => {
    expect(stepOf(remember({ total: null }), B, "/sales?city=Lyon")?.total).toBeNull();
    // Liste et total sont lus à part : jamais « 4 sur 3 ».
    expect(stepOf(remember({ total: 3 }), D, "/sales?city=Lyon")?.total).toBe(4);
  });

  it("liste absente : aucune navigation", () => {
    expect(stepOf(null, B, "/sales?city=Lyon")).toBeNull();
    expect(stepOf(readSearchTrail(), B, "/sales?city=Lyon")).toBeNull();
  });

  it("liste périmée : autre recherche, autre origine, vente absente ou valeur illisible", () => {
    const raw = remember({ returnTo: "/sales?city=Lyon" });
    expect(stepOf(raw, B, "/sales?city=Pau")).toBeNull();
    expect(stepOf(raw, B, "/sales?city=Lyon&page=2")).toBeNull();
    expect(stepOf(raw, B, "/favoris")).toBeNull();
    expect(stepOf(raw, Z, "/sales?city=Lyon")).toBeNull();
    expect(stepOf("{pas du json", B, "/sales?city=Lyon")).toBeNull();
    const parsed = JSON.parse(raw!);
    expect(stepOf(JSON.stringify({ ...parsed, version: 0 }), B, "/sales?city=Lyon")).toBeNull();
    expect(
      stepOf(JSON.stringify({ ...parsed, saleIds: [1, 2] }), B, "/sales?city=Lyon"),
    ).toBeNull();
    expect(stepOf(JSON.stringify({ ...parsed, offset: -1 }), B, "/sales?city=Lyon")).toBeNull();
  });

  it("une seule vente dans la page : rien à parcourir", () => {
    const raw = remember({ saleIds: [A], total: 1 });
    expect(stepOf(raw, A, "/sales?city=Lyon")).toBeNull();
  });

  it("ne garde qu'une recherche : la dernière affichée remplace la précédente", () => {
    const [X, Y] = [24, 25].map(saleId);
    remember({ returnTo: "/sales?city=Lyon" });
    const raw = remember({ returnTo: "/sales?city=Pau", saleIds: [X, Y] });
    expect(stepOf(raw, B, "/sales?city=Lyon")).toBeNull();
    expect(stepOf(raw, X, "/sales?city=Pau")?.nextHref).toBe(
      `/sales/${Y}?from=%2Fsales%3Fcity%3DPau`,
    );
  });
});

describe("parseSearchTrail", () => {
  it("ignore une liste écrite il y a plus de 30 minutes", () => {
    vi.useFakeTimers({ now: new Date("2026-12-10T10:00:00Z") });
    const raw = remember();
    const savedAt = Date.now();
    expect(parseSearchTrail(raw, savedAt + 30 * 60_000)).not.toBeNull();
    expect(parseSearchTrail(raw, savedAt + 30 * 60_000 + 1)).toBeNull();
    // Horloge reculée depuis l'écriture : même limite dans l'autre sens.
    expect(parseSearchTrail(raw, savedAt - 30 * 60_000 - 1)).toBeNull();
    const withoutDate = JSON.parse(raw!);
    delete withoutDate.savedAt;
    expect(parseSearchTrail(JSON.stringify(withoutDate), savedAt)).toBeNull();
  });

  it("n'accepte que des identifiants de vente (UUID)", () => {
    const raw = remember();
    const parsed = JSON.parse(raw!);
    for (const intruder of ["a", "javascript:alert(1)", "../compte", `${A}/x`]) {
      const saleIds = [A, intruder, C];
      expect(parseSearchTrail(JSON.stringify({ ...parsed, saleIds }))).toBeNull();
    }
    expect(
      parseSearchTrail(JSON.stringify({ ...parsed, saleIds: [A.toUpperCase()] })),
    ).not.toBeNull();
  });

  it("plafonne la liste : une page trop longue n'est ni gardée ni relue", () => {
    const many = Array.from({ length: 201 }, (_, index) => saleId(index + 1));
    expect(remember({ saleIds: many, total: 500 })).toBeNull();
    const raw = remember({ saleIds: many.slice(0, 200), total: 500 });
    expect(parseSearchTrail(raw)).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parseSearchTrail(JSON.stringify({ ...parsed, saleIds: many }))).toBeNull();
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
