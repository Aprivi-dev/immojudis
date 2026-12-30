import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { AuctionSale } from "@/lib/types";
import {
  buildSearchStatistics,
  draftNumberError,
  draftToSearch,
  emptySearchDraft,
  historyModeForDraftChange,
  draftRangeError,
  searchToDraft,
  saleDatesError,
  typeDraftNumber,
  type DraftNumberField,
  type SearchDraft,
} from "./search-page-state";

describe("saisie des nombres", () => {
  it("lit les écritures courantes d'un montant et d'une surface", () => {
    const search = draftToSearch(
      {
        ...emptySearchDraft(),
        minPrice: "150.000",
        maxPrice: "250k",
        maxPricePerM2: "3 500 €/m²",
        minSqft: "60 m²",
        maxSqft: "62,5",
        minBeds: "2",
      },
      {},
    );
    expect(search).toMatchObject({
      minPrice: 150_000,
      maxPrice: 250_000,
      maxPricePerM2: 3_500,
      minSqft: 60,
      maxSqft: 62.5,
      minBeds: 2,
    });
  });

  /** Le brouillon après ces frappes successives dans un champ où l'on vient d'entrer. */
  const typed = (draft: SearchDraft, field: DraftNumberField, ...texts: string[]) =>
    texts.reduce((next, text, index) => typeDraftNumber(next, field, text, index === 0), draft);

  it("garde le critère d'avant la frappe, et le dit, quand la saisie est refusée", () => {
    const before = { minPrice: 100_000, maxPrice: 200_000, minSqft: 40, minBeds: 3 };
    let draft = typed(searchToDraft(before), "minPrice", "-5");
    draft = typed(draft, "maxPrice", "200 000 000");
    draft = typed(draft, "minSqft", "1.500");
    draft = typed(draft, "minBeds", "deux");
    expect(draftToSearch(draft, {})).toMatchObject(before);
    expect(draftNumberError(draft, "minPrice")).toMatch(/^0\s€ au minimum\.$/);
    expect(draftNumberError(draft, "maxPrice")).toMatch(/^100\s000\s000\s€ au maximum\.$/);
    expect(draftNumberError(draft, "minSqft")).toMatch(/^Surface illisible/);
    expect(draftNumberError(draft, "minBeds")).toMatch(/^Nombre illisible/);
    expect(draftNumberError(draft, "maxSqft")).toBeNull();
  });

  it("n'applique pas le début d'une saisie illisible", () => {
    const start = searchToDraft({ maxPrice: 250_000 });
    const range = typed(start, "maxPrice", "180 000", "180 000 à", "180 000 à 200 000");
    expect(draftToSearch(range, {}).maxPrice).toBe(250_000);
    // Reprise du champ sans l'avoir corrigé : le critère d'avant reste le même.
    expect(draftToSearch(typed(range, "maxPrice", "180 000 a"), {}).maxPrice).toBe(250_000);
    expect(draftToSearch(typed(range, "maxPrice", "190 000"), {}).maxPrice).toBe(190_000);
    const empty = typed(emptySearchDraft(), "maxPrice", "180 000", "180 000 à");
    expect(draftToSearch(empty, {}).maxPrice).toBeUndefined();
  });

  it("retire le critère quand le champ est vidé, et arrondit un montant à l'euro", () => {
    expect(draftToSearch(emptySearchDraft(), { maxPrice: 200_000 }).maxPrice).toBeUndefined();
    const draft = { ...emptySearchDraft(), maxPrice: "250000,4" };
    expect(draftToSearch(draft, {}).maxPrice).toBe(250_000);
  });

  it("relit sans la changer une surface à trois décimales venue de l'adresse", () => {
    const search = { minSqft: 62.125 };
    expect(draftToSearch(searchToDraft(search), search).minSqft).toBe(62.125);
    expect(draftNumberError(searchToDraft(search), "minSqft")).toBeNull();
  });

  it("ne garde le rayon qu'avec une adresse « autour de »", () => {
    const around = {
      ...emptySearchDraft(),
      aroundAddress: "1 place Bellecour",
      aroundRadius: "15",
    };
    expect(draftToSearch(around, {}).aroundRadius).toBe(15);
    expect(draftToSearch({ ...around, aroundAddress: "" }, {}).aroundRadius).toBeUndefined();
    expect(draftToSearch({ ...around, aroundAddress: "  " }, {}).aroundRadius).toBeUndefined();
  });
});

describe("draftRangeError : mise à prix", () => {
  const range = (minPrice: string, maxPrice: string) =>
    draftRangeError({ ...emptySearchDraft(), minPrice, maxPrice }, "maxPrice");

  it("dit que la mise à prix minimum dépasse le maximum", () => {
    expect(range("300000", "100000")).toBe("La mise à prix minimum dépasse le maximum");
  });

  it("se tait quand les montants sont cohérents, égaux ou incomplets", () => {
    expect(range("100000", "300000")).toBeNull();
    expect(range("100000", "100000")).toBeNull();
    expect(range("100000", "")).toBeNull();
    expect(range("", "100000")).toBeNull();
    expect(range("abc", "100000")).toBeNull();
  });

  it("compare les montants tels qu'ils sont lus", () => {
    expect(range("150.000", "100k")).toBe("La mise à prix minimum dépasse le maximum");
  });
});

describe("draftRangeError : surface", () => {
  const range = (minSqft: string, maxSqft: string) =>
    draftRangeError({ ...emptySearchDraft(), minSqft, maxSqft }, "minSqft");

  it("dit que la surface minimum dépasse le maximum", () => {
    expect(range("120", "60")).toBe("La surface minimum dépasse le maximum");
  });

  it("se tait quand les surfaces sont cohérentes, égales ou incomplètes", () => {
    expect(range("60", "120")).toBeNull();
    expect(range("60", "60")).toBeNull();
    expect(range("60", "")).toBeNull();
    expect(range("", "60")).toBeNull();
    expect(range("abc", "60")).toBeNull();
  });
});

describe("bornes inversées", () => {
  it("garde la dernière fourchette cohérente : la frappe de « 300000 » passe par « 3 », « 30 »…", () => {
    const applied = { minPrice: 50_000, maxPrice: 200_000, minSqft: 40, maxSqft: 90 };
    const draft = { ...searchToDraft(applied), maxPrice: "30", minSqft: "120" };
    expect(draftToSearch(draft, applied)).toMatchObject(applied);
    expect(draftToSearch({ ...draft, maxPrice: "300000" }, applied).maxPrice).toBe(300_000);
  });

  it("garde aussi les dates appliquées, et le dit", () => {
    const applied = { minSaleDate: "2027-01-05" };
    const draft = { ...searchToDraft(applied), maxSaleDate: "2026-12-31" };
    expect(draftToSearch(draft, applied)).toMatchObject(applied);
    expect(draftToSearch(draft, applied).maxSaleDate).toBeUndefined();
    expect(saleDatesError(draft)).toBe("La date de début dépasse la date de fin");
  });
});

describe("année en cours de frappe", () => {
  it.each(["0002-02-28", "0020-02-28", "0202-02-28"])("%s n'est pas une date", (maxSaleDate) => {
    const draft = { ...emptySearchDraft(), minSaleDate: "2027-01-05", maxSaleDate };
    const search = draftToSearch(draft, {});
    expect(search.minSaleDate).toBe("2027-01-05");
    expect(search.maxSaleDate).toBeUndefined();
    expect(saleDatesError(draft)).toBe("Écrivez les quatre chiffres de l’année");
  });
});

describe("historyModeForDraftChange", () => {
  const base = searchToDraft({});

  it("ajoute une étape à l'historique pour un choix : type de vente, type de bien, case, lieu", () => {
    expect(historyModeForDraftChange(base, { ...base, saleType: "tribunal" })).toBe("push");
    expect(historyModeForDraftChange(base, { ...base, homeTypes: ["house"] })).toBe("push");
    expect(historyModeForDraftChange(base, { ...base, houseWithLand: true })).toBe("push");
    expect(historyModeForDraftChange(base, { ...base, dpeClasses: ["A"] })).toBe("push");
    expect(historyModeForDraftChange(base, { ...base, minSaleDate: "2099-01-01" })).toBe("push");
    expect(historyModeForDraftChange(base, { ...base, city: "Pau", department: "" })).toBe("push");
  });

  it("remplace l'adresse pendant la frappe : montant, surface, mots-clés", () => {
    expect(historyModeForDraftChange(base, { ...base, maxPrice: "1" })).toBe("replace");
    expect(historyModeForDraftChange(base, { ...base, minSqft: "6" })).toBe("replace");
    expect(historyModeForDraftChange(base, { ...base, keywords: "jar" })).toBe("replace");
  });

  it("remplace dès qu'une saisie accompagne un choix, et quand rien n'a changé", () => {
    expect(historyModeForDraftChange(base, { ...base, saleType: "notary", maxPrice: "100" })).toBe(
      "replace",
    );
    expect(historyModeForDraftChange(base, base)).toBe("replace");
  });
});

describe("filtres « sous la fourchette » et « sans point à vérifier » dans le formulaire", () => {
  it("font l'aller-retour entre la recherche et le brouillon", () => {
    const draft = searchToDraft({ belowRange: true, noPointsToVerify: true });
    expect(draft).toMatchObject({ belowRange: true, noPointsToVerify: true });
    expect(draftToSearch(draft, {})).toMatchObject({ belowRange: true, noPointsToVerify: true });
  });

  it("sont éteints dans un brouillon vide et absents de la recherche", () => {
    expect(emptySearchDraft()).toMatchObject({ belowRange: false, noPointsToVerify: false });
    const search = draftToSearch(emptySearchDraft(), {});
    expect(search.belowRange).toBeUndefined();
    expect(search.noPointsToVerify).toBeUndefined();
  });

  it("restent une étape de l'historique après la frappe d'un montant", () => {
    const applied = searchToDraft({ maxPrice: 150_000 });
    const draft = typeDraftNumber(emptySearchDraft(), "maxPrice", "150000", true);
    expect(historyModeForDraftChange(applied, { ...draft, belowRange: true })).toBe("push");
  });

  it("s'écrivent comme un choix : « Retour » les défait", () => {
    const before = emptySearchDraft();
    expect(historyModeForDraftChange(before, { ...before, belowRange: true })).toBe("push");
    expect(historyModeForDraftChange(before, { ...before, noPointsToVerify: true })).toBe("push");
  });
});

describe("résumé de la page affichée", () => {
  const sale = (overrides: Partial<AuctionSale>): AuctionSale => ({
    ...EXAMPLE_SALE,
    starting_price_eur: 100_000,
    app_surface_m2: 50,
    sale_date: "2999-01-01T09:00:00.000Z",
    source_blocks: { dpe_classe: "C" },
    ...overrides,
  });

  it("suit la règle des statistiques du serveur : médianes et score moyen arrondis", () => {
    const statistics = buildSearchStatistics([
      sale({ id: "a", investment_score: 61, starting_price_eur: 100_001 }),
      sale({ id: "b", investment_score: 62, starting_price_eur: 100_000 }),
    ]);

    expect(statistics.medianPrice).toBe(100_001);
    expect(statistics.averageScore).toBe(62);
    expect(statistics.dpeKnownCount).toBe(2);
    expect(statistics.dpeCounts.C).toBe(2);
  });

  it("reste vide sans vente", () => {
    expect(buildSearchStatistics([])).toMatchObject({
      medianPrice: null,
      medianPricePerM2: null,
      averageScore: null,
      dpeKnownCount: 0,
    });
  });
});
