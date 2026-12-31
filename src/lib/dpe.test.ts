import { describe, expect, it } from "vitest";
import {
  dpeClassFromText,
  dpeMatches,
  extractDpe,
  normalizeDpeClass,
  piecesDpeClass,
  type DpeClass,
  type StructuredDpeDiagnostic,
} from "@/lib/dpe";

describe("DPE helpers", () => {
  it.each([
    "Appartement à Toulouse, bâtiment A. Diagnostics techniques disponibles.",
    "DPE à confirmer",
    "DPE a confirmer",
    "DPE A CONFIRMER",
    "Diagnostic électrique : anomalie B.",
  ])("does not invent a rating from %s", (text) => {
    expect(normalizeDpeClass(text)).toBeNull();
    expect(dpeClassFromText(text)).toBeNull();
  });
  it("extracts explicit prose ratings and refuses conflicting ratings", () => {
    expect(dpeClassFromText("Appartement : DPE F, GES C.")).toBe("F");
    expect(dpeClassFromText("Classe énergétique : E. Diagnostic disponible.")).toBe("E");
    expect(dpeClassFromText("DPE F. Autre diagnostic : DPE C.")).toBeNull();
  });
  it("normalizes valid energy classes", () => {
    expect(normalizeDpeClass("a")).toBe("A");
    expect(normalizeDpeClass("DPE C")).toBe("C");
    expect(normalizeDpeClass("Z")).toBeNull();
  });

  it("extracts DPE class from source blocks first", () => {
    expect(
      extractDpe({
        source_blocks: { dpe_classe: "e" },
        documents_rich: [],
      }).class,
    ).toBe("E");
  });

  it("reads the class Avoventes writes under `dpe_class`", () => {
    expect(extractDpe({ source_blocks: { dpe_class: "E" }, documents_rich: [] })).toMatchObject({
      class: "E",
      source: "source_blocks",
    });
  });

  it("ne fait pas d'une valeur hors classe A à G une classe (« Vierge »)", () => {
    expect(extractDpe({ source_blocks: { dpe: "Vierge" }, documents_rich: [] })).toMatchObject({
      class: null,
      label: null,
      source: null,
    });
    // Une clé hors classe est sautée : la suivante qui donne une classe est retenue.
    expect(
      extractDpe({ source_blocks: { dpe_classe: "Vierge", dpe: "D" }, documents_rich: [] }).class,
    ).toBe("D");
  });

  it("conflit `dpe_classe` / `dpe_class` : `dpe_classe`, lue avant la clé d'Avoventes, l'emporte", () => {
    // Une vente qui porte les deux garde la classe qu'elle affichait avant la lecture de `dpe_class`.
    expect(
      extractDpe({ source_blocks: { dpe_classe: "D", dpe_class: "E" }, documents_rich: [] }).class,
    ).toBe("D");
  });

  describe("priorité de l’annonce sur le DPE ADEME rapproché par adresse", () => {
    const ademeDiagnostic = (dpeClass: DpeClass): StructuredDpeDiagnostic => ({
      diagnosticNumber: "2133E0178774F",
      dpeClass,
      gesClass: "B",
      establishedAt: "2025-05-10",
      validUntil: "2035-05-09",
      propertyType: "maison",
      surfaceM2: 82.4,
      energyConsumptionKwhM2Year: 142,
      emissionsKgCo2M2Year: 18,
      confidence: 0.91,
      sourceApi: "ADEME DPE Open Data",
    });
    const listing = (dpeClass: string | null) => ({
      source_blocks: dpeClass ? { dpe_classe: dpeClass } : null,
      documents_rich: [],
    });

    it("annonce seule : la classe de l’annonce, sans phrase", () => {
      expect(extractDpe(listing("E"))).toEqual({
        class: "E",
        label: "DPE E",
        source: "source_blocks",
        diagnostic: null,
        notice: null,
      });
    });

    it("ADEME seule : la classe ADEME, présentée comme un rapprochement par adresse", () => {
      expect(extractDpe(listing(null), [ademeDiagnostic("C")])).toMatchObject({
        class: "C",
        label: "DPE C",
        source: "ademe",
        diagnostic: { diagnosticNumber: "2133E0178774F", gesClass: "B" },
        notice:
          "DPE rapproché par adresse (base ADEME) : il peut concerner un autre logement de l’immeuble.",
      });
    });

    it("pièce : sa classe passe devant l’ADEME, après l’annonce, et l’écart est dit", () => {
      const diagnostics = [ademeDiagnostic("C")];
      expect(extractDpe(listing(null), diagnostics, "F")).toEqual({
        class: "F",
        label: "DPE F",
        source: "documents",
        diagnostic: null,
        notice: "Les pièces indiquent DPE F ; la base ADEME indique DPE C pour cette adresse.",
      });
      expect(extractDpe(listing("E"), diagnostics, "F").class).toBe("E");
      expect(extractDpe(listing(null), [], "F")).toMatchObject({ class: "F", notice: null });
    });

    it("concordants : la classe de l’annonce, complétée par le diagnostic ADEME", () => {
      expect(extractDpe(listing("C"), [ademeDiagnostic("C")])).toMatchObject({
        class: "C",
        source: "source_blocks",
        diagnostic: { diagnosticNumber: "2133E0178774F", gesClass: "B" },
        notice: null,
      });
    });

    it("contradictoires : la classe de l’annonce, l’écart signalé, le diagnostic ADEME écarté", () => {
      expect(extractDpe(listing("E"), [ademeDiagnostic("C")])).toEqual({
        class: "E",
        label: "DPE E",
        source: "source_blocks",
        diagnostic: null,
        notice: "L’annonce indique DPE E ; la base ADEME indique DPE C pour cette adresse.",
      });
    });

    it("aucun : ni classe ni phrase", () => {
      expect(extractDpe(listing(null), [])).toEqual({
        class: null,
        label: null,
        source: null,
        diagnostic: null,
        notice: null,
      });
    });
  });

  it("supports class filters", () => {
    expect(dpeMatches("B", ["A", "B"])).toBe(true);
    expect(dpeMatches("F", ["A", "B"])).toBe(false);
    expect(dpeMatches(null, ["A"])).toBe(false);
    expect(dpeMatches(null, [])).toBe(true);
  });
});

describe("classe du bien ou règle générale", () => {
  it.each([
    "Logements classés DPE F ou G : audit énergétique obligatoire.",
    "Audit obligatoire : DPE F, G.",
    "Audit obligatoire pour un DPE E, F ou G.",
    "Interdiction progressive : DPE F à G.",
    "Les logements classés DPE G sont interdits à la location.",
    "Un audit accompagne tout logement de classe énergie F.",
    "Le DPE n'est pas de classe E.",
    "Le DPE serait de classe E.",
    "Le DPE est de classe E après travaux.",
    "Après travaux, étiquette énergie C.",
    "Objectif : étiquette énergie B.",
    "DPE de classe F ou G.",
    "Étiquette énergie : A à G",
    "Étiquette énergie A B C D E F G",
    "Étiquette énergie E. Étiquette énergie F.",
    "Étiquette énergie a été établie.",
    "Étiquette climat E",
    "Le DPE de l'appartement voisin est de classe E.",
    "Appartement voisin : étiquette énergie E",
    "Les logements dont le DPE est de classe G sont interdits à la location.",
    "Le locataire souhaite un DPE de classe C.",
    "DPE de classe C obligatoire en 2034.",
    "DPE C exigé en 2034.",
    "DPE : D. DPE de classe E pour l'annexe.",
  ])("ne lit pas de classe dans « %s »", (text) => {
    expect(dpeClassFromText(text)).toBeNull();
  });

  it.each([
    ["DPE : F", "F"],
    ["Appartement de classe énergie F.", "F"],
    ["DPE F / GES C", "F"],
    ["DPE F, GES G", "F"],
    ["DPE F et GES G", "F"],
    ["Logement classé DPE G.", "G"],
    ["DPE F, garage et cave.", "F"],
    ["DPE C, D pour le GES", "C"],
    ["Classe énergie : E, F en GES", "E"],
    ["DPE E, a proximité des commerces", "E"],
    ["Vente de 2 logements DPE E", "E"],
    ["Logement DPE F, audit énergétique obligatoire fourni", "F"],
    ["Logement DPE G, interdit à la location", "G"],
    ["Immeuble de 3 logements classe énergie E", "E"],
    ["Le DPE est de classe E.", "E"],
    ["Le DPE est de classe E, C'est un logement ancien.", "E"],
    ["DPE de classe E. Le locataire souhaite un DPE de classe C.", "E"],
    ["DPE en classe E, GES C", "E"],
    ["Étiquette énergie E et étiquette climat C", "E"],
    ["Étiquette énergétique : E", "E"],
  ])("« %s » : %s", (text, dpeClass) => {
    expect(dpeClassFromText(text)).toBe(dpeClass);
  });
});

describe("piecesDpeClass : la classe que donnent les pièces", () => {
  const point = (title: string, explanation: string | null = null) => ({ title, explanation });
  it.each([
    ["extraction seule", "D", null, "D"],
    ["lecture seule", null, [point("Diagnostic", "Un DPE classe E est joint.")], "E"],
    ["les deux concordent", "D", [point("DPE D"), point("Toiture")], "D"],
    ["les deux se contredisent", "D", [point("DPE E")], null],
    ["deux logements dans les pièces", null, [point("DPE D"), point("DPE F")], null],
    ["une pièce qui en cite deux", "D", [point("DPE D", "Ancien DPE F.")], null],
    ["valeur hors classe", "vierge", [point("Humidité")], null],
    ["rien", undefined, null, null],
  ])("%s", (_, extractedClass, readingPoints, expected) => {
    expect(piecesDpeClass({ extractedClass, readingPoints })).toBe(expected);
  });
});
