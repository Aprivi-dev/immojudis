import { describe, expect, it } from "vitest";
import { capMapPoints } from "./map-points";

const sales = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (list: Array<{ id: string }>) => list.map((sale) => sale.id);

describe("capMapPoints", () => {
  it("rend la liste reçue elle-même sous le plafond, sans rien réordonner", () => {
    const all = sales("a", "b", "c", "d");
    const shown = capMapPoints(all, 4, new Set(["d"]), "b", sales("c"));
    expect(shown).toBe(all);
    expect(ids(shown)).toEqual(["a", "b", "c", "d"]);
  });

  it("garde l'ordre reçu au plafond quand il n'y a ni pépite, ni sélection, ni page", () => {
    const all = sales("a", "b", "c", "d");
    expect(ids(capMapPoints(all, 2, undefined, null, []))).toEqual(["a", "b"]);
    expect(ids(capMapPoints(all, 2, new Set(), null, []))).toEqual(["a", "b"]);
  });

  it("met les pépites avant les autres ventes quand le plafond coupe la liste", () => {
    const cut = capMapPoints(sales("a", "b", "c", "d", "e"), 3, new Set(["d", "e"]), null, []);
    expect(ids(cut)).toEqual(["d", "e", "a"]);
  });

  it("reconnaît une pépite en capitales et plafonne même les pépites", () => {
    const cut = capMapPoints(sales("A1", "B2", "C3"), 2, new Set(["b2", "c3"]), null, []);
    expect(ids(cut)).toEqual(["B2", "C3"]);
    expect(ids(capMapPoints(sales("x", "y", "z"), 1, new Set(["y", "z"]), null, []))).toEqual([
      "y",
    ]);
  });

  it("garde sur la carte les ventes de la page, dans l'ordre de la liste, avant le reste", () => {
    // « z » est sur la page mais sans point (non localisée) : elle ne prend pas de place.
    const all = sales("a", "b", "c", "d", "e", "f");
    const cut = capMapPoints(all, 3, undefined, null, sales("e", "z", "b"));
    expect(ids(cut)).toEqual(["e", "b", "a"]);
  });

  it("place les pépites, puis la page, puis le reste", () => {
    const all = sales("a", "b", "c", "d", "e", "f");
    const cut = capMapPoints(all, 4, new Set(["f"]), null, sales("d"));
    expect(ids(cut)).toEqual(["f", "d", "a", "b"]);
  });

  it("page plus longue que la place laissée par les pépites : les pépites restent, la page perd sa fin", () => {
    const all = sales("a", "b", "c", "d", "e", "f");
    const cut = capMapPoints(all, 3, new Set(["e"]), null, sales("c", "a", "b"));
    expect(ids(cut)).toEqual(["e", "c", "a"]);
  });

  it("garde la vente sélectionnée hors de la page avant la page, à sa place de dessin", () => {
    const all = sales("a", "b", "c", "d", "e", "f");
    // Sans sélection, « f » serait coupée ; c'est la fin de la page (« b ») qui cède sa place.
    const cut = capMapPoints(all, 4, new Set(["e"]), "f", sales("c", "a", "b"));
    expect(ids(cut)).toEqual(["e", "c", "a", "f"]);
  });

  it("sélectionner un point déjà dessiné ne change ni les points ni leur ordre", () => {
    const all = sales("a", "b", "c", "d", "e", "f");
    const before = capMapPoints(all, 4, new Set(["e"]), null, sales("c"));
    expect(ids(capMapPoints(all, 4, new Set(["e"]), "b", sales("c")))).toEqual(ids(before));
  });
});
