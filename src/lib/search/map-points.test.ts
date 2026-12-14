import { describe, expect, it } from "vitest";
import { capMapPoints } from "./map-points";

const sales = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (list: Array<{ id: string }>) => list.map((sale) => sale.id);

describe("capMapPoints", () => {
  it("rend la liste reçue elle-même sous le plafond, sans rien réordonner", () => {
    const all = sales("a", "b", "c", "d");
    const shown = capMapPoints(all, 4, new Set(["d"]), sales("c"));
    expect(shown).toBe(all);
    expect(ids(shown)).toEqual(["a", "b", "c", "d"]);
  });

  it("garde l'ordre reçu au plafond quand il n'y a ni pépite ni page", () => {
    expect(ids(capMapPoints(sales("a", "b", "c", "d"), 2, undefined, []))).toEqual(["a", "b"]);
    expect(ids(capMapPoints(sales("a", "b", "c", "d"), 2, new Set(), []))).toEqual(["a", "b"]);
  });

  it("met les pépites avant les autres ventes quand le plafond coupe la liste", () => {
    const cut = capMapPoints(sales("a", "b", "c", "d", "e"), 3, new Set(["d", "e"]), []);
    expect(ids(cut)).toEqual(["d", "e", "a"]);
  });

  it("reconnaît une pépite en capitales et plafonne même les pépites", () => {
    const cut = capMapPoints(sales("A1", "B2", "C3"), 2, new Set(["b2", "c3"]), []);
    expect(ids(cut)).toEqual(["B2", "C3"]);
    expect(ids(capMapPoints(sales("x", "y", "z"), 1, new Set(["y", "z"]), []))).toEqual(["y"]);
  });

  it("garde sur la carte les ventes de la page, dans l'ordre de la liste, avant le reste", () => {
    // « z » est sur la page mais sans point (non localisée) : elle ne prend pas de place.
    const cut = capMapPoints(
      sales("a", "b", "c", "d", "e", "f"),
      3,
      undefined,
      sales("e", "z", "b"),
    );
    expect(ids(cut)).toEqual(["e", "b", "a"]);
  });

  it("place les pépites, puis la page, puis le reste", () => {
    const cut = capMapPoints(sales("a", "b", "c", "d", "e", "f"), 4, new Set(["f"]), sales("d"));
    expect(ids(cut)).toEqual(["f", "d", "a", "b"]);
  });

  it("page plus longue que la place laissée par les pépites : les pépites restent, la page perd sa fin", () => {
    const cut = capMapPoints(
      sales("a", "b", "c", "d", "e", "f"),
      3,
      new Set(["e"]),
      sales("c", "a", "b"),
    );
    expect(ids(cut)).toEqual(["e", "c", "a"]);
  });

  it("la page déjà sur la carte n'ajoute aucun identifiant à la relecture IA (page et carte réunies)", () => {
    const page = sales("s7", "s8");
    const all = sales("s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8");
    const reviewed = new Set(ids([...page, ...capMapPoints(all, 4, undefined, page)]));
    expect(reviewed.size).toBe(4);
  });
});
