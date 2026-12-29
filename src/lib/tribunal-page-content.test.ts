import { describe, expect, it } from "vitest";
import {
  aggregateDepartments,
  departmentFromCode,
  nextDaySales,
  type DepartmentSaleInput,
} from "@/lib/department-pages";
import type { PublicTribunalActivity } from "@/lib/public-tribunal-activity";
import {
  emptyTribunalAnswer,
  emptyTribunalPageDescription,
  indexableTribunalPages,
  isTribunalPageIndexable,
  nearbySalesArea,
  nearbyTribunals,
  tribunalAnswer,
  tribunalNearbySales,
} from "./tribunal-page-content";
import { tribunalPages } from "./tribunal-pages";

const NOW = new Date("2026-10-15T08:00:00Z");

function court(
  searchName: string,
  upcomingCount: number,
  department: string | null = "81",
  code = `code-${searchName}`,
): PublicTribunalActivity {
  return {
    code,
    name: searchName.replace(/^TJ /, ""),
    searchName,
    city: null,
    department,
    upcomingCount,
    nextSaleDate: null,
    medianStartingPriceEur: null,
    pricedCount: 0,
    houseCount: 0,
    apartmentCount: 0,
    otherCount: 0,
  } as PublicTribunalActivity;
}

function sale(
  id: string,
  department: string,
  overrides: Partial<DepartmentSaleInput> = {},
): DepartmentSaleInput {
  return {
    id,
    department,
    city: "Lourdes",
    propertyType: "house",
    saleDate: "2027-01-14T13:00:00Z",
    startingPriceEur: 45_000,
    surfaceM2: null,
    venueType: "tribunal",
    status: "scheduled",
    ...overrides,
  };
}

const plain = (text: string) => text.replace(/\s/g, " ");
const catalogueOf = (...sales: DepartmentSaleInput[]) => aggregateDepartments(sales, NOW);
const tarn = departmentFromCode("81")!;

describe("tribunalAnswer", () => {
  const answer = (count: number, ...sales: Partial<DepartmentSaleInput>[]) =>
    plain(
      tribunalAnswer(
        court("TJ Tarbes", count),
        nextDaySales(
          // Les ventes du tribunal n'ont pas de département : il est celui de la page.
          sales.map((fields, index) => {
            const { department: _, ...row } = sale(`s${index}`, "65", fields);
            return row;
          }),
          NOW,
        ),
      ),
    );

  it("donne le nombre de ventes et la prochaine audience avec son bien", () => {
    expect(answer(3, {}, { saleDate: "2027-02-01T13:00:00Z" })).toBe(
      "Nous avons relevé 3 ventes immobilières à venir au tribunal judiciaire de Tarbes. La prochaine audience de vente connue est annoncée le 14 janvier 2027 : une maison à Lourdes, mise à prix 45 000 €.",
    );
    expect(answer(1, {})).toMatch(/^Nous avons relevé 1 vente immobilière à venir au tribunal/);
  });

  it("n'écrit que ce qui est connu du bien", () => {
    expect(answer(1, { city: null, startingPriceEur: null, propertyType: null })).toMatch(
      / : un bien immobilier\.$/,
    );
    expect(answer(1, { city: "Le Puy-en-Velay", propertyType: "land" })).toContain(
      ": un terrain au Puy-en-Velay, mise à prix",
    );
  });

  it("dit simplement plusieurs ventes le même jour", () => {
    expect(answer(2, {}, { city: "Tarbes" })).toMatch(
      /le 14 janvier 2027, avec plusieurs ventes ce jour-là\.$/,
    );
  });

  it("n'annonce aucune date pour une vente reportée seule, ni pour une liste illisible", () => {
    const text = "Nous avons relevé 1 vente immobilière à venir au tribunal judiciaire de Tarbes.";
    expect(answer(1, { status: "postponed" })).toBe(text);
    expect(answer(1)).toBe(text);
  });

  it("date une vente d'outre-mer sur son lieu", () => {
    expect(answer(1, { saleDate: "2027-01-14T21:00:00Z", timeZone: "Indian/Reunion" })).toContain(
      "le 15 janvier 2027",
    );
  });
});

describe("ventes proches d'un tribunal sans vente", () => {
  it("prend celles du département, puis des départements limitrophes, six au plus", () => {
    const catalogue = catalogueOf(
      sale("t1", "81", { city: "Castres" }),
      sale("reportee", "81", { city: "Albi", status: "postponed" }),
      ...Array.from({ length: 7 }, (_, index) =>
        sale(`g${index}`, "31", { city: `Commune ${index}`, saleDate: "2026-12-01T13:00:00Z" }),
      ),
      sale("nord", "59"),
    );
    const { own, neighbors } = tribunalNearbySales(catalogue, tarn, NOW);
    expect(own.map(({ id }) => id)).toEqual(["t1"]);
    expect(neighbors).toHaveLength(5);
    expect(neighbors.every(({ department }) => department === "31")).toBe(true);
    expect(tribunalNearbySales(catalogue, null, NOW)).toEqual({ own: [], neighbors: [] });
  });

  it("nomme seulement les lieux qui ont des ventes montrées", () => {
    const own = [sale("a", "81")];
    const neighbors = [sale("b", "31")];
    expect(nearbySalesArea(tarn, { own, neighbors })).toBe(
      "dans le Tarn et les départements voisins",
    );
    expect(nearbySalesArea(departmentFromCode("43")!, { own, neighbors })).toBe(
      "en Haute-Loire et dans les départements voisins",
    );
    expect(nearbySalesArea(tarn, { own, neighbors: [] })).toBe("dans le Tarn");
    expect(nearbySalesArea(tarn, { own: [], neighbors })).toBe("dans les départements voisins");
  });

  it("dit d'abord les ventes proches, puis l'absence de vente relevée", () => {
    const albi = court("TJ Albi", 0);
    const none =
      "Nous n’avons relevé aucune vente immobilière à venir au tribunal d’Albi pour le moment.";
    const one = { own: [sale("a", "81", { city: "Castres" })], neighbors: [] };
    expect(plain(emptyTribunalAnswer(albi, tarn, one, NOW))).toBe(
      `Voici la prochaine vente immobilière relevée dans le Tarn. Sa date est le 14 janvier 2027 : une maison à Castres (81), mise à prix 45 000 €. ${none}`,
    );
    const open = { own: [sale("a", "81", { closing: true })], neighbors: [] };
    expect(plain(emptyTribunalAnswer(albi, tarn, open, NOW))).toContain(
      "Sa clôture est le 14 janvier 2027",
    );
    expect(emptyTribunalAnswer(albi, tarn, { own: [], neighbors: [] }, NOW)).toBe(none);
  });

  it("décrit la page par ses ventes proches et leur prochaine date, en 158 caractères au plus", () => {
    const albi = court("TJ Albi", 0);
    const nearby = {
      own: [sale("a", "81")],
      neighbors: [sale("b", "31", { saleDate: "2026-12-01T13:00:00Z" })],
    };
    expect(emptyTribunalPageDescription(albi, tarn, nearby, NOW)).toBe(
      "2 ventes immobilières aux enchères à venir relevées près du tribunal judiciaire d’Albi. Prochaine date : 1er décembre 2026.",
    );
    expect(emptyTribunalPageDescription(albi, tarn, { ...nearby, neighbors: [] }, NOW)).toBe(
      "La prochaine vente immobilière aux enchères relevée près du tribunal judiciaire d’Albi, dans le Tarn. Prochaine date : 14 janvier 2027.",
    );
  });
});

describe("indexation", () => {
  it("demande un nom lisible, et une vente au tribunal ou trois ventes proches", () => {
    expect(isTribunalPageIndexable(court("TJ Albi", 1), 0)).toBe(true);
    expect(isTribunalPageIndexable(court("TJ Albi", 0), 3)).toBe(true);
    expect(isTribunalPageIndexable(court("TJ Albi", 0), 2)).toBe(false);
    expect(isTribunalPageIndexable(court("justice_tj_1_210", 12), 6)).toBe(false);
  });

  it("liste les tribunaux à ventes, puis ceux du référentiel qui montrent assez de ventes proches", () => {
    const directory = [
      { code: "albi", name: "Albi", searchName: "TJ Albi", city: null, department: "81" },
      { code: "lille", name: "Lille", searchName: "TJ Lille", city: null, department: "59" },
      { code: "tpi", name: "Papeete", searchName: "TPI Papeete", city: null, department: "987" },
    ];
    const items = [court("TJ Brest", 1, "29", "brest"), court("justice_tj_1_210", 9, "81", "x")];
    const catalogue = catalogueOf(
      ...["Castres", "Gaillac", "Mazamet"].map((city) => sale(city, "81", { city })),
    );
    const slugs = (value: typeof catalogue | null) =>
      indexableTribunalPages(items, directory, value, NOW).map(({ slug }) => slug);
    expect(slugs(catalogue)).toEqual(["tribunal-judiciaire-brest", "tribunal-judiciaire-albi"]);
    expect(slugs(null)).toEqual(["tribunal-judiciaire-brest"]);
  });
});

describe("nearbyTribunals", () => {
  it("complète jusqu'à six tribunaux, et rien sans département", () => {
    const pages = tribunalPages([
      court("TJ Albi", 2),
      court("TJ Castres", 1),
      ...Array.from({ length: 7 }, (_, index) => court(`TJ Ville${index}`, 1, "31")),
      court("TJ Lille", 9, "59"),
    ]);
    const { pages: shown, beyondDepartment } = nearbyTribunals(pages, "code-TJ Albi", tarn);
    expect(beyondDepartment).toBe(true);
    expect(shown).toHaveLength(6);
    expect(shown[0].activity.name).toBe("Castres");
    expect(nearbyTribunals(pages, "code-TJ Albi", null).pages).toEqual([]);
  });
});
