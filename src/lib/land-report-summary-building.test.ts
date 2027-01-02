import { describe, expect, it } from "vitest";
import { landReport, parcel } from "@/test/land-report-cases";
import { LAND_BUILDINGS_VERSION } from "./land-planning/buildings";
import { buildingLine } from "./land-report-summary-building";
import type { LandBuilding } from "./land-report-types";

const HOUSE: LandBuilding = {
  usage: "Résidentiel",
  footprintM2: 90,
  heightM: 6,
  levels: 2,
  dwellings: 1,
  yearBuilt: 1972,
  yearIsRounded: false,
  walls: ["aggloméré"],
  roof: ["tuiles"],
};
const NOTHING = { levels: null, dwellings: null, yearBuilt: null, walls: [], roof: [] };
const ASBESTOS = "Bâtiment d’avant juillet 1997 selon le fisc";
const LEAD = "Logement d’avant 1949 selon le fisc";

function line(
  building: Partial<LandBuilding> | null = {},
  {
    total = 1,
    level = "confirmed",
    ...listing
  }: Partial<Parameters<typeof buildingLine>[1]> & {
    total?: number;
    level?: "confirmed" | "probable";
  } = {},
) {
  const buildings = {
    version: LAND_BUILDINGS_VERSION,
    readAt: "2027-01-02T00:00:00.000Z",
    parcelIds: [parcel().id],
    total,
    items: building ? [{ ...HOUSE, ...building }] : [],
  };
  return buildingLine(
    { ...landReport(), buildings },
    { propertyFamily: "house", yearBuilt: null, knownRiskTypes: [], ...listing },
    level,
  );
}

describe("texte", () => {
  it.each([
    [{}, {}, "Construit en 1972 selon le fisc · 2 niveaux · murs en aggloméré, toit en tuiles"],
    [
      { yearBuilt: 1900, yearIsRounded: true, walls: ["pierre", "briques"], roof: [] },
      {},
      "Construit vers 1900 selon le fisc · 2 niveaux · murs en pierre et briques",
    ],
    [
      { levels: 5, dwellings: 18, walls: [], roof: [] },
      { propertyFamily: "apartment" },
      "Immeuble construit en 1972 selon le fisc · 5 niveaux · 18 logements",
    ],
    [
      { yearBuilt: null, levels: 1, dwellings: 3, walls: [], roof: [] },
      {},
      "Immeuble : 1 niveau selon le fisc · 3 logements",
    ],
    [{ ...NOTHING, roof: ["ardoises"] }, {}, "Toit en ardoises selon le fisc"],
    [
      { walls: [], roof: [] },
      { total: 3 },
      "Bâtiment principal (3 sur la parcelle) : construit en 1972 selon le fisc · 2 niveaux",
    ],
    [{}, { total: 5 }, "5 bâtiments sur la parcelle"],
    [NOTHING, { total: 2 }, "2 bâtiments sur la parcelle"],
  ] as const)("%j %j", (building, listing, text) => {
    expect(line(building as Partial<LandBuilding>, listing)?.text.replaceAll("\u00a0", " ")).toBe(
      text,
    );
  });

  it("un nombre ne se sépare jamais de son unité, ni l'année de « en »", () => {
    const shared = line({ dwellings: 18 }, { propertyFamily: "apartment" })!.text;
    expect(shared).toMatch(/en\u00a01972 .*2\u00a0niveaux · 18\u00a0logements/);
    expect(line({}, { total: 5 })!.text).toMatch(/^5\u00a0bâtiments/);
  });

  it("aucun bâtiment, ou rien de sûr : pas de ligne", () => {
    expect(line(null, { total: 0 })).toBeNull();
    expect(line(NOTHING)).toBeNull();
  });
});

describe("précisions", () => {
  const first = (...args: Parameters<typeof line>) => line(...args)?.notes.join(" | ");

  it.each([
    ["maison de 1948", { yearBuilt: 1948 }, {}, LEAD],
    ["maison de 1949", { yearBuilt: 1949 }, {}, ASBESTOS],
    ["maison de 1996", { yearBuilt: 1996 }, {}, ASBESTOS],
    [
      "local d'avant 1949",
      { yearBuilt: 1930, usage: "Industriel", dwellings: 0 },
      { propertyFamily: "commercial" },
      ASBESTOS,
    ],
    [
      "maison de 1930, amiante déjà relevé",
      { yearBuilt: 1930 },
      { knownRiskTypes: ["asbestos"] },
      LEAD,
    ],
  ] as const)("%s", (_name, building, listing, start) => {
    expect(first(building, listing as never)).toMatch(new RegExp(`^${start}`));
  });

  it.each([
    ["à partir de 1997", { yearBuilt: 1997 }, {}],
    ["amiante déjà relevé dans les pièces", {}, { knownRiskTypes: ["asbestos"] }],
    ["parcelle seulement probable", {}, { level: "probable" }],
    ["plusieurs bâtiments", {}, { total: 2 }],
    ["terrain", {}, { propertyFamily: "land" }],
    ["parking", {}, { propertyFamily: "parking" }],
  ] as const)("aucune : %s", (_name, building, listing) => {
    expect(first(building, listing as never)).toBe("");
  });

  it("l'écart de plus de dix ans avec l'annonce remplace les diagnostics", () => {
    expect(first({}, { yearBuilt: 1983 })).toBe(
      "L’annonce indique 1983 : faites préciser l’année.",
    );
    expect(first({}, { yearBuilt: 1982 })).toMatch(ASBESTOS);
  });
});
