import { describe, expect, it } from "vitest";
import {
  buildCadastralAnalysis,
  formatCadastralReference,
  listingCadastralReferences,
} from "@/lib/cadastre-analysis";
import { EXAMPLE_SALE } from "@/lib/example-sale";

describe("cadastral analysis", () => {
  it("preserves the prefixed cadastral reference in the real Toulouse source wording", () => {
    const analysis = buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      source_description:
        "Résidence cadastrée Section 844 AN n°112, pour une contenance de 44a 34ca. Tél 05.61.52.36.83.",
      description: null,
      source_blocks: null,
      source_blocks_by_source: null,
      risks: [],
    });
    expect(analysis.references).toEqual([
      expect.objectContaining({
        prefix: "844",
        section: "AN",
        number: "112",
        confidence: "inferred",
      }),
    ]);
    expect(formatCadastralReference(analysis.references[0])).toBe("Section 844 AN n° 112");
  });

  it("does not turn phone numbers, dates or apartment types into parcel references", () => {
    const analysis = buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: {
        page_text:
          "Plan cadastral disponible. Tél 05.61.52.36.83. Audience le 10 septembre. Appartement T5. Les 216 lots.",
      },
      source_blocks_by_source: null,
      description: null,
      source_description: null,
      risks: [],
      documents_rich: [],
      land_surface_m2: null,
    });
    expect(analysis.references).toEqual([]);
    expect(analysis.status).toBe("missing");
  });

  it("keeps a real explicit section without collecting unrelated numbers from the same page", () => {
    const analysis = buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: {
        page_text:
          "Tél 05.61.52.36.83, vente le 10. Parcelle cadastrée section AN n° 112. Appartement T5, 216 lots.",
      },
      source_blocks_by_source: null,
      description: null,
      source_description: null,
      risks: [],
    });
    expect(analysis.references).toEqual([
      expect.objectContaining({ section: "AN", number: "112", confidence: "inferred" }),
    ]);
    expect(analysis.confidence).toBe("medium");
  });

  it("does not combine section and number from separate source records", () => {
    const analysis = buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: { first: { cadastral_section: "AB" }, second: { numero_parcelle: "42" } },
      source_blocks_by_source: null,
      description: null,
      source_description: null,
      risks: [],
    });
    expect(analysis.references).toEqual([]);
  });

  it("accepts a compact reference only in a dedicated cadastral field", () => {
    const analysis = buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: { cadastre: "AB 42", terrain: "T5" },
      source_blocks_by_source: null,
      description: null,
      source_description: null,
      risks: [],
    });
    expect(analysis.references).toEqual([
      expect.objectContaining({ section: "AB", number: "42", confidence: "direct" }),
    ]);
  });

  it("does not use generated descriptions as cadastral evidence", () => {
    const analysis = buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: null,
      source_blocks_by_source: null,
      description: null,
      source_description: null,
      llm_display_description: "Section ZZ n° 999",
      about_description: "Section ZZ n° 999",
      risks: [],
    });
    expect(analysis.references).toEqual([]);
  });

  it("uses API Carto structured parcels before text-only cadastral signals", () => {
    const analysis = buildCadastralAnalysis(
      {
        ...EXAMPLE_SALE,
        description: "Maison vendue avec références cadastrales à confirmer.",
        source_blocks: null,
        land_surface_m2: null,
      },
      [
        {
          parcelKey: "33063-AB-0123",
          parcelId: "33063000AB0123",
          codeInsee: "33063",
          department: "33",
          city: "Bordeaux",
          section: "AB",
          parcelNumber: "0123",
          surfaceM2: 480,
          centroidLat: 44.8378,
          centroidLng: -0.5792,
          matchKind: "point_intersection",
          confidence: 0.88,
          sourceApi: "API Carto Cadastre",
        },
      ],
    );

    expect(analysis).toMatchObject({
      available: true,
      status: "identified",
      confidence: "medium",
      confidenceLabel: "Référence détectée à confirmer",
      landSurfaceM2: 480,
      structuredParcels: [
        {
          parcelKey: "33063-AB-0123",
          section: "AB",
          parcelNumber: "0123",
          surfaceM2: 480,
        },
      ],
      references: [
        {
          section: "AB",
          number: "0123",
          confidence: "inferred",
        },
      ],
    });
    expect(analysis.sources).toContain("API Carto Cadastre");
    expect(analysis.limitations.join(" ")).toContain("position du bien");
  });

  it("uses structured source blocks as high-confidence cadastral references", () => {
    const analysis = buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      land_surface_m2: 480,
      source_blocks: {
        cadastral_section: "AB",
        numero_parcelle: "123",
      },
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "identified",
      confidence: "high",
      landSurfaceM2: 480,
      references: [
        {
          section: "AB",
          number: "123",
          confidence: "direct",
        },
      ],
    });
    expect(analysis.summary).toContain("Section AB");
    expect(analysis.nextActions).toEqual(
      expect.arrayContaining([
        "Vérifier la concordance section/numéro avec le plan cadastral et le cahier des conditions de vente.",
      ]),
    );
  });

  it("extracts cadastral references from source text when the wording is explicit", () => {
    const analysis = buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      source_description:
        "Maison édifiée sur une parcelle cadastrée section ZK n° 42, avec cour et dépendance.",
      source_blocks: null,
    });

    expect(analysis.status).toBe("identified");
    expect(analysis.confidence).toBe("medium");
    expect(analysis.references).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          section: "ZK",
          number: "42",
          confidence: "inferred",
        }),
      ]),
    );
  });

  it("marks cadastral documents as available even before a section number is extracted", () => {
    const analysis = buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: null,
      documents_rich: [
        {
          url: "/plan-cadastre.pdf",
          label: "Plan cadastral annexé",
          type: "cadastre",
          document_type: "cadastre",
          extraction_status: "downloaded",
        },
      ],
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "document_referenced",
      confidenceLabel: "Pièce cadastrale repérée",
      documents: [{ label: "Plan cadastral annexé", type: "cadastre", url: "/plan-cadastre.pdf" }],
    });
    expect(analysis.nextActions[0]).toBe(
      "Relever la section et le numéro de parcelle dans la pièce cadastrale.",
    );
  });

  it("keeps the analysis explicit when no cadastral signal is present", () => {
    const analysis = buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      description: "Appartement T2 avec balcon.",
      source_blocks: null,
      documents_rich: [],
      land_surface_m2: null,
      risks: [],
    });

    expect(analysis).toMatchObject({
      available: false,
      status: "missing",
      confidence: "low",
      references: [],
      documents: [],
    });
    expect(analysis.summary).toBe(
      "Référence cadastrale absente ou à confirmer dans le plan officiel.",
    );
  });
});

describe("nombre de pièces cadastrales", () => {
  it.each([
    [1, "(1 document)."],
    [2, "(2 documents)."],
  ])("%i pièce : %s", (count, text) => {
    const analysis = buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: null,
      documents_rich: Array.from({ length: count }, (_, index) => ({
        url: `/plan-${index}.pdf`,
        label: `Plan cadastral ${index}`,
        type: "cadastre",
        document_type: "cadastre",
        extraction_status: "downloaded",
      })),
    });
    expect(analysis.summary).toContain(text);
  });
});

describe("référence de parcelle ou simple mesure", () => {
  const references = (source_description: string) =>
    buildCadastralAnalysis({
      ...EXAMPLE_SALE,
      title: "Maison",
      description: null,
      source_description,
      surface_evidence: null,
      source_blocks: null,
      source_blocks_by_source: null,
      documents_rich: [],
      risks: [],
    }).references.map(({ section, number }) => `${section} ${number}`);

  it.each([
    "Maison sur une parcelle de 450 m².",
    "MAISON SUR UNE PARCELLE DE 450 M².",
    "Maison édifiée sur une parcelle de 1 110 m².",
    "Terrain cadastré pour 1250 m².",
    "Terrain cadastré pour 12 a 50 ca.",
    "Parcelle à 450 m du centre.",
    "Plan cadastré en 2019.",
    "Terrain divisé : parcelle B 450 m².",
    "MAISON CADASTRÉE AU 45 RUE DE PARIS",
    "Immeubles cadastrés 12 rue Foch",
    "Parcelles 12 et 13",
    "Cadastré section AB, 10 rue Foch",
    "Cadastré section AB, 10 Grande Rue",
  ])("aucune référence dans « %s »", (text) => {
    expect(references(text)).toEqual([]);
  });

  it.each([
    ["Maison cadastrée section AB n° 12.", "AB 12"],
    ["Maison cadastrée AB 12.", "AB 12"],
    ["maison cadastrée ab 12", "AB 12"],
    ["MAISON CADASTREE AB 12", "AB 12"],
    ["Terrain, section B numéro 1 250 pour 3 a 20 ca.", "B 1250"],
    ["Terrain cadastré section AB n° 12 450 m².", "AB 12"],
    ["Terrain cadastré section AB n° 12, 3 pièces.", "AB 12"],
    ["Maison cadastrée section AB n° 12, 45, rue Foch.", "AB 12"],
    ["Maison cadastrée section AB n° 12, 45 bis rue Foch.", "AB 12"],
    ["Cadastré section AB n° 12, T5, 2 chambres.", "AB 12"],
    ["Cadastré section AB n° 12 et 13 lots de copropriété.", "AB 12"],
    ["Cadastré section AB n° 12, RD 25.", "AB 12"],
    ["Cadastré section AB n° 12, 05 61 52 36 83.", "AB 12"],
    ["Cadastré section AB n° 12, 10/09/2026.", "AB 12"],
    ["Cadastré section AB n° 12, 450 m².", "AB 12"],
    ["Cadastré section AB n° 12 - 33000 Bordeaux.", "AB 12"],
    ...[
      ", 1 520 m²",
      ", 5 a 20 ca",
      " - 3 a 45 ca",
      ", 45 000 €",
      " - 10, rue Foch",
      ", 10-12 rue Foch",
      ", 10 et 12 rue Foch",
      ", 10, Grande Rue",
      ", 10 Petite Rue",
      ", n° 10 rue Foch",
      ", 10, La Canebière",
      ", 10 bis, rue Foch",
      ", 3,5 ha",
      ", 1 ha 20",
      " pour 1 ha 20",
      " (5 a 20 ca)",
      " (1 520 m²)",
      " et une cave",
      ", lot 3",
      " et lot 3",
      ", page 4",
      ", 2e étage",
      ", 1 et 2ème étages",
      ", 3 à 5 pièces",
      " - 10 septembre 2026",
      ", 10 septembre 2026",
      " - 2019.",
      ", 12 450.",
      ", D 910",
      " et N 20",
      ", B 4.",
    ].map((rest) => [`Maison cadastrée section AB n° 12${rest}`, "AB 12"]),
    ["Maison cadastrée section AB n° 12 450.", "AB 12"],
    ["Terrain cadastré section DE n° 45.", "DE 45"],
    ["TERRAIN CADASTRE SECTION DE N° 45", "DE 45"],
    ["CADASTREE SECTION A 125", "A 125"],
    ["CADASTRÉ SECTION D 451 POUR 3 A", "D 451"],
    ["cadastré section a 125", "A 125"],
    ["CADASTREE SECTION EN 12", "EN 12"],
    ["CADASTREE SECTION AU 12", "AU 12"],
    ["CADASTREE SECTION LE 12", "LE 12"],
    ["CADASTREE SECTION DE 12", "DE 12"],
  ])("« %s » : %s", (text, reference) => {
    expect(references(text)).toEqual([reference]);
  });

  it.each([
    ["Parcelles cadastrées section AB n° 12 et 13.", ["AB 12", "AB 13"]],
    ["Maison cadastrée section ZD n° 323 et 328", ["ZD 323", "ZD 328"]],
    ["Parcelles cadastrées AB 12, 13 et 14.", ["AB 12", "AB 13", "AB 14"]],
    ["Cadastré section AB nos 12, 13, pour 3 a 20 ca.", ["AB 12", "AB 13"]],
    ["Cadastré sections AM n°346 et AN n°12", ["AM 346", "AN 12"]],
    ["PARCELLES A 125 ET A 126", ["A 125", "A 126"]],
    ["Cadastré AM 346 349 352", ["AM 346", "AM 349", "AM 352"]],
    ["Cadastré section AB n° 12 à 15.", ["AB 12", "AB 13", "AB 14", "AB 15"]],
    ["Terrain cadastré section AB n° 5 125 et 126.", ["AB 5"]],
    ["Maison cadastrée section AB n° 12 et 13, 10 rue Foch", ["AB 12", "AB 13"]],
    ["Cadastrée section AB n° 12 et 13, 1 520 m²", ["AB 12", "AB 13"]],
    ["Cadastrée section AB n° 12, 13 et 14 (5 a 20 ca)", ["AB 12", "AB 13", "AB 14"]],
    ["Cadastrée section AB n° 12 et 13 à Bordeaux", ["AB 12", "AB 13"]],
    ["Cadastrée section AB n° 12 et 13, maison de 3 pièces", ["AB 12", "AB 13"]],
    ["Cadastrée section D n° 12, D 13", ["D 12", "D 13"]],
    ["Cadastré AB 12 et D n° 910", ["AB 12", "D 910"]],
    ["Parcelles n° 12 et 13 section AB", ["AB 12", "AB 13"]],
    ["Parcelle n° 12, section 844 AN.", ["AN 12"]],
    ["Parcelles n° 12 section AB n° 13", ["AB 13"]],
  ])("liste « %s »", (text, expected) => {
    expect(references(text)).toEqual(expected);
  });

  it.each([
    ["Terrain cadastré 826 AE 188.", "826"],
    ["Référence cadastrale : 826 AE 188", "826"],
    ["Terrain cadastré section 826 AE n° 188", "826"],
    ["Terrain cadastré AE 188", null],
  ])("préfixe de « %s »", (source_description, prefix) => {
    expect(listingCadastralReferences({ ...NO_TEXT, source_description })).toEqual([
      expect.objectContaining({ prefix, section: "AE", number: "188" }),
    ]);
  });

  it("« parcelle 120 A 130 » n'est pas le préfixe d'une section A", () => {
    expect(references("PARCELLE 120 A 130")).toEqual([]);
  });
});

const NO_TEXT = {
  title: null,
  source_description: null,
  surface_evidence: null,
  source_blocks: null,
  source_blocks_by_source: null,
};

describe("annonce en plusieurs lots", () => {
  const source_description =
    "Commune : parcelle cadastrée section AA n° 1. Lot n° 1 : maison cadastrée section AB n° 12. " +
    "2ème lot : terrain cadastré section AC n° 5.";
  const references = (title: string | null, text = source_description) =>
    listingCadastralReferences({ ...NO_TEXT, title, source_description: text }).map(
      ({ section, number }) => `${section} ${number}`,
    );

  it("ne prend pas la parcelle rattachée à un autre lot que celui du titre", () => {
    expect(references("Lot 2 - Terrain")).toEqual(["AA 1", "AC 5"]);
    expect(references("1er lot : maison")).toEqual(["AA 1", "AB 12"]);
  });

  it("garde toutes les références quand le lot de l'annonce n'est pas connu", () => {
    expect(references("Maison et terrain")).toEqual(["AA 1", "AB 12", "AC 5"]);
  });

  it("ne confond pas avec les lots d'une copropriété", () => {
    const text = "Immeuble cadastré section AB n° 12. Lot n° 5 : appartement. Lot n° 7 : cave.";
    expect(references("Appartement, lot 5", text)).toEqual(["AB 12"]);
  });

  it.each(["Le tout cadastré", "L'ensemble est cadastré", "Immeuble cadastré"])(
    "garde la référence commune écrite après les lots : « %s »",
    (words) => {
      const text = `Lot n° 5 : un appartement. Lot n° 7 : une cave. ${words} section AB n° 12 et 13.`;
      expect(references("Appartement, lot n° 5", text)).toEqual(["AB 12", "AB 13"]);
    },
  );

  it("ne prend pas la seule référence du texte si c'est celle d'un autre lot", () => {
    const text = "Lot 1 : appartement. Lot 2 : terrain cadastré section AC n° 5.";
    expect(references("Lot 1", text)).toEqual([]);
  });
});
