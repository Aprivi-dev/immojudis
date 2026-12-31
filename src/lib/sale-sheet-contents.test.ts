import { describe, expect, it } from "vitest";
import { assessSaleCeilingInputs } from "@/lib/sale-ceiling";
import {
  isSparseSheet,
  salePieceCount,
  saleSheetContents,
  sheetCeilingGap,
  sheetEstimate,
  sheetLines,
  sheetOpenedItems,
  sheetReading,
  sheetWarning,
  sheetWithEnteredSurface,
  type SaleSheetContents,
  type SheetEstimate,
} from "@/lib/sale-sheet-contents";
import type { AuctionSale } from "@/lib/types";

const sale = (overrides: Partial<AuctionSale> = {}) =>
  ({ id: "s1", property_type: "apartment", ...overrides }) as AuctionSale;
type Market = Parameters<typeof sheetEstimate>[0];
/** Une estimation fiable, et ce qui la change. */
const estimated = (overrides: Market["estimate"] = {}): Market => ({
  estimate: {
    actionable: true,
    sampleSize: 12,
    effectiveSampleSize: 9,
    segment: "apartment",
    collectionComplete: true,
    locationApproximate: false,
    recentTransactions: [{}] as never,
    ...overrides,
  },
});
const unreliable = (overrides: Market["estimate"] = {}) =>
  estimated({ actionable: false, ...overrides });
const contentsOf = (
  overrides: Partial<AuctionSale> = {},
  market: Market | null = estimated(),
  options: { surfaceEntered?: boolean; checking?: boolean } = {},
) =>
  saleSheetContents({
    sale: sale(overrides),
    inputs: assessSaleCeilingInputs({
      sale: sale(overrides),
      aiProjections: null,
      aiReviewStatus: "disabled",
    }),
    pieceCount: 3,
    market,
    reading: "completed",
    ...options,
  });

const complete: SaleSheetContents = {
  surface: "published",
  occupancy: "published",
  pieceCount: 3,
  reading: "completed",
  estimate: "possible",
  references: "sales",
  photoCount: 4,
};
const values = (contents: SaleSheetContents) => sheetLines(contents).map(({ value }) => value);

describe("sheetEstimate", () => {
  it.each<[string, Market, SheetEstimate]>([
    ["fiable", estimated(), "possible"],
    ["surface provisoire", unreliable({ subjectSurfaceEstimated: true }), "surface"],
    [
      "12 ventes, adresse approximative",
      unreliable({ locationApproximate: true }),
      "approximate_location",
    ],
    [
      "12 ventes, collecte incomplète",
      unreliable({ collectionComplete: false }),
      "incomplete_collection",
    ],
    ["12 ventes, prix dispersés", unreliable(), "dispersion"],
    ["parking, 14 ventes", unreliable({ segment: "parking", sampleSize: 14 }), "parking"],
    ["3 ventes", unreliable({ sampleSize: 3, locationApproximate: true }), "comparables"],
    ["effectif trop concentré", unreliable({ effectiveSampleSize: 2.4 }), "comparables"],
    ["surfaces élargies", unreliable({ comparableMode: "same_type_expanded" }), "comparables"],
    ["médiane de repli", unreliable({ comparableMode: "geographic_aggregate" }), "comparables"],
  ])("%s", (_label, market, expected) => {
    expect(sheetEstimate(market)).toBe(expected);
  });

  it.each([
    ["insufficient_data", "PARTIAL_RIGHTS", "partial_rights"],
    ["insufficient_data", "NO_COMPARABLES", "comparables"],
    ["insufficient_data", "INVALID_INPUT", "unavailable"],
    ["insufficient_data", null, "unavailable"],
    ["failed", null, "unavailable"],
    ["queued", null, "pending"],
  ] as const)("sans estimation, %s %s : %s", (status, code, expected) => {
    expect(sheetEstimate({ estimate: null, status, code })).toBe(expected);
  });
});

describe("saleSheetContents", () => {
  it("compte une surface provisoire comme absente pour l'estimation", () => {
    // 50 m² par défaut : la fiche n'affiche pas de surface.
    expect(contentsOf()).toMatchObject({ surface: "missing", estimate: "surface" });
    expect(contentsOf({ title: "Studio" })).toMatchObject({
      surface: "provisional",
      estimate: "surface",
    });
    expect(contentsOf({ app_surface_m2: 60 }, { estimate: null, status: "queued" })).toMatchObject({
      surface: "published",
      estimate: "pending",
    });
    expect(contentsOf({ property_type: "house", land_surface_m2: 800 })).toMatchObject({
      surface: "land_only",
      estimate: "surface",
    });
  });

  it("terrain : estimé sur sa surface, sauf si le titre de la source dit une maison", () => {
    const land = { property_type: "land", land_surface_m2: 800 };
    expect(contentsOf(land)).toMatchObject({ surface: "published", estimate: "possible" });
    expect(
      contentsOf({ ...land, source_blocks: { titre_detail: "Maison de ville" } } as never),
    ).toMatchObject({ estimate: "conflict", references: null });
  });

  it("stationnement sans surface : estimé à la place, la surface n'est pas le motif", () => {
    expect(
      contentsOf({ property_type: "parking" }, unreliable({ segment: "parking" })),
    ).toMatchObject({ surface: "missing", estimate: "parking", references: "sales" });
  });

  it("surface publiée de moins de 9 m² : trop petite, pas absente", () => {
    expect(contentsOf({ property_type: "other", app_surface_m2: 6 })).toMatchObject({
      surface: "published",
      estimate: "small_surface",
    });
  });

  it("garde le motif que la surface ne lèverait pas, et l'estimation faite sur la surface saisie", () => {
    const refused = {
      estimate: null,
      status: "insufficient_data",
      code: "PARTIAL_RIGHTS",
    } as const;
    expect(contentsOf({}, refused).estimate).toBe("partial_rights");
    expect(contentsOf({}, estimated(), { surfaceEntered: true }).estimate).toBe("possible");
  });

  it("vente fermée, surface déjà saisie : l'estimation se fera sur elle", () => {
    expect(sheetWithEnteredSurface(contentsOf())).toMatchObject({ estimate: "entered" });
    const other = contentsOf({ app_surface_m2: 60 }, unreliable());
    expect(sheetWithEnteredSurface(other)).toBe(other);
  });

  it("pendant la lecture du serveur : vérification en cours, sauf motif déjà connu", () => {
    expect(contentsOf({ app_surface_m2: 60 }, null, { checking: true }).estimate).toBe("checking");
    expect(contentsOf({}, null, { checking: true }).estimate).toBe("surface");
    expect(contentsOf({ app_surface_m2: 60 }, null).estimate).toBeNull();
  });

  it("dit l'occupation publiée ou non, sans la valeur", () => {
    expect(contentsOf({ occupancy_status: "rented" }).occupancy).toBe("published");
    expect(contentsOf({ occupancy_status: "unknown" }).occupancy).toBe("missing");
  });

  it("lit l'état de la lecture des pièces", () => {
    const read = (status: string, partial = false) => sheetReading({ status, partial });
    expect(sheetReading(null)).toBe("pending");
    expect([read("no_text"), read("failed"), read("completed"), read("completed", true)]).toEqual([
      "unreadable",
      "unreadable",
      "completed",
      "partial",
    ]);
  });

  it("compte les pièces que la fiche ouverte liste, sans doublon ni lien refusé", () => {
    const url = "https://pieces.test/cahier.pdf";
    const served = sale({
      document_count: 5,
      documents_rich: [{ url }, { url }, { url: "javascript:alert(1)" }],
    } as never);
    expect(salePieceCount(served, { locked: false })).toBe(1);
    expect(salePieceCount(sale({ document_count: 5 }), { locked: false })).toBe(0);
    expect(salePieceCount(sale({ document_count: 5 }), { locked: true })).toBe(5);
  });
});

describe("textes de la fiche", () => {
  it("cinq lignes en toutes lettres", () => {
    expect(sheetLines(complete).map(({ label }) => label)).toEqual([
      "Surface",
      "Occupation",
      "Pièces du dossier",
      "Estimation du prix de marché",
      "Photos",
    ]);
    expect(values(complete)).toEqual([
      "publiée",
      "publiée",
      "3 pièces, lues",
      "possible",
      "4 photos publiées",
    ]);
    expect(
      values({
        surface: "missing",
        occupancy: "missing",
        pieceCount: 0,
        reading: "pending",
        estimate: "surface",
        references: null,
        photoCount: 0,
      }),
    ).toEqual([
      "non précisée",
      "non précisée",
      "aucune pièce publiée à ce jour",
      "impossible : surface absente",
      "aucune photo publiée",
    ]);
    expect(
      values({ ...complete, pieceCount: 1, reading: "pending", estimate: "comparables" }),
    ).toEqual([
      "publiée",
      "publiée",
      "1 pièce, pas encore lue",
      "pas assez de ventes comparables",
      "4 photos publiées",
    ]);
  });

  it("dit ce qui est partiel, indicatif, en vérification ou à calculer", () => {
    expect(values({ ...complete, reading: "partial" })[2]).toBe("3 pièces, lues en partie");
    expect(values({ ...complete, surface: "review", estimate: "review" }).slice(0, 4)).toEqual([
      "en cours de vérification",
      "publiée",
      "3 pièces, lues",
      "impossible : données de l’annonce en cours de vérification",
    ]);
    const estimateLine = (estimate: SheetEstimate | null) => values({ ...complete, estimate })[3];
    expect(estimateLine("approximate_location")).toBe(
      "indicative, sans valeur fiable : adresse approximative",
    );
    expect(estimateLine("parking")).toBe("indicative, sans valeur fiable : calcul à la place");
    expect(estimateLine("small_surface")).toBe("impossible : surface trop petite pour ce calcul");
    expect(estimateLine("entered")).toBe("à calculer sur votre surface");
    expect(estimateLine("checking")).toBe("vérification en cours");
    expect(estimateLine(null)).toBe("non vérifiée pour le moment");
  });

  it("une estimation indicative n'est pas dite absente", () => {
    const parking = { ...complete, estimate: "parking" } as const;
    expect(sheetWarning(parking, "X")).toBe(
      "Pas d’estimation fiable à ce jour pour cette vente : calcul à la place.",
    );
    expect(sheetWarning({ ...parking, pieceCount: 0 }, "X")).toContain(
      "ne contient ni pièce ni estimation fiable.",
    );
  });

  it("avertit de ce qui manque, et de tout ce qui s'ouvre pour une fiche presque vide", () => {
    expect(sheetWarning(complete, "X")).toBeNull();
    expect(sheetWarning({ ...complete, estimate: "pending" }, "X")).toBeNull();
    expect(sheetWarning({ ...complete, pieceCount: 0 }, "X")).toBe(
      "Aucune pièce publiée à ce jour : le déblocage n’ouvre aucun document à lire.",
    );
    expect(sheetWarning({ ...complete, estimate: "comparables" }, "X")).toBe(
      "Pas d’estimation possible à ce jour pour cette vente : pas assez de ventes comparables.",
    );
    const sparse = { ...complete, pieceCount: 0, estimate: "surface" } as const;
    expect(isSparseSheet(sparse)).toBe(true);
    expect(sheetWarning(sparse, "l’urbanisme")).toBe(
      "À ce jour, cette fiche ne contient ni pièce ni estimation. Nous ne pouvons pas dire si elles seront ajoutées. Le déblocage ouvre seulement : l’urbanisme.",
    );
  });

  it("ne laisse promettre que l'existant ; dans le doute, ne retire rien", () => {
    expect(sheetOpenedItems(null)).toEqual({
      pieces: true,
      reading: true,
      estimate: true,
      references: null,
    });
    expect(sheetOpenedItems({ ...complete, reading: "unreadable" })).toEqual({
      pieces: true,
      reading: false,
      estimate: true,
      references: "sales",
    });
    expect(sheetOpenedItems({ ...complete, pieceCount: 0, estimate: "comparables" })).toEqual({
      pieces: false,
      reading: false,
      estimate: false,
      references: "sales",
    });
  });

  it("donne au plafond le motif de l'estimation", () => {
    expect(sheetCeilingGap(complete)).toBeNull();
    expect(sheetCeilingGap({ ...complete, estimate: "surface" })).toEqual({
      kind: "incomplete",
      reason: "surface manquante",
    });
    expect(sheetCeilingGap({ ...complete, estimate: "partial_rights" })?.kind).toBe("refused");
  });
});
