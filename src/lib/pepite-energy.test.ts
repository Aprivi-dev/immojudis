import { describe, expect, it } from "vitest";
import type { DpeClass } from "@/lib/dpe";
import { pepiteDpeDiagnostic, selectPepiteDpe, type PepiteDpeRow } from "./pepite-energy";

const row = (overrides: Partial<PepiteDpeRow> = {}): PepiteDpeRow => ({
  diagnostic_number: "2026A0001",
  dpe_class: "F",
  established_at: "2025-03-01",
  confidence: 0.9,
  property_type: "maison",
  ...overrides,
});
const select = (
  rows: PepiteDpeRow[],
  listingClass: unknown = null,
  piecesClass: DpeClass | null = null,
  saleDpeFirst = true,
) =>
  selectPepiteDpe({
    diagnostics: rows.map(pepiteDpeDiagnostic),
    listingClass,
    piecesClass,
    saleDpeFirst,
  });

describe("DPE retenu pour le coût de rénovation énergétique", () => {
  it("retient la classe de l'ADEME d'une maison quand sa confiance est d'au moins 0,8", () => {
    expect(select([row({ dpe_class: "G", confidence: 0.8 })])).toEqual({
      dpeClass: "G",
      dpeSource: "ademe",
    });
    expect(select([row({ dpe_class: "F", confidence: 1 })])).toEqual({
      dpeClass: "F",
      dpeSource: "ademe",
    });
  });

  it("ne lit jamais le diagnostic d'un appartement ou d'un logement de type inconnu", () => {
    for (const property_type of ["appartement", "immeuble", null]) {
      expect(select([row({ property_type, confidence: 1 })])).toEqual({
        dpeClass: null,
        dpeSource: null,
      });
    }
  });

  it("ne fait jamais passer l'ADEME devant l'annonce ou une pièce, avec ou sans diagnostic", () => {
    for (const rows of [[], [row({ dpe_class: "E", confidence: 0.95 })]]) {
      expect(select(rows, "G")).toEqual({ dpeClass: "G", dpeSource: "listing" });
      expect(select(rows, null, "C")).toEqual({ dpeClass: "C", dpeSource: "documents" });
      expect(select(rows, "D", "C")).toEqual({ dpeClass: "D", dpeSource: "listing" });
    }
  });

  it("rejoue l'ordre de pepite-v1.2 et v2.1 : l'ADEME d'abord, puis l'annonce, jamais les pièces", () => {
    const replay = (rows: PepiteDpeRow[], listing: unknown, pieces: DpeClass | null = null) =>
      select(rows, listing, pieces, false);
    expect(replay([row({ dpe_class: "E", confidence: 0.95 })], "G")).toEqual({
      dpeClass: "E",
      dpeSource: "ademe",
    });
    expect(replay([row({ property_type: "appartement", confidence: 0.8 })], "D").dpeClass).toBe(
      "F",
    );
    expect(replay([row({ confidence: 0.79 })], "D", "C")).toEqual({
      dpeClass: "D",
      dpeSource: "listing",
    });
    expect(replay([], null, "C")).toEqual({ dpeClass: null, dpeSource: null });
  });

  it("ne retient jamais une classe ADEME de confiance faible quand l'annonce ne dit rien", () => {
    expect(select([row({ dpe_class: "G", confidence: 0.79 })])).toEqual({
      dpeClass: null,
      dpeSource: null,
    });
    expect(select([row({ dpe_class: "G", confidence: null })])).toEqual({
      dpeClass: null,
      dpeSource: null,
    });
  });

  it("retombe sur l'annonce quand le diagnostic de l'ADEME n'a pas de classe", () => {
    expect(select([row({ dpe_class: null, confidence: 0.99 })], "F")).toEqual({
      dpeClass: "F",
      dpeSource: "listing",
    });
  });

  it("prend le diagnostic de meilleure confiance parmi plusieurs", () => {
    expect(
      select([
        row({ diagnostic_number: "a", dpe_class: "C", confidence: 0.82 }),
        row({ diagnostic_number: "b", dpe_class: "G", confidence: 0.97 }),
        row({ diagnostic_number: "c", dpe_class: "A", confidence: 0.4 }),
      ]),
    ).toEqual({ dpeClass: "G", dpeSource: "ademe" });
  });

  it("lit la classe de l'annonce telle que la fiche la lit (casse, préfixe), et ignore une valeur invalide", () => {
    expect(select([], "f")).toEqual({ dpeClass: "F", dpeSource: "listing" });
    expect(select([], "DPE G")).toEqual({ dpeClass: "G", dpeSource: "listing" });
    for (const invalid of ["H", "", "  ", 4, null, undefined, "classe inconnue"]) {
      expect(select([], invalid), String(invalid)).toEqual({ dpeClass: null, dpeSource: null });
    }
  });

  it("rend un DPE inconnu sans diagnostic ni annonce", () => {
    expect(select([])).toEqual({ dpeClass: null, dpeSource: null });
  });
});
