import { describe, expect, it, vi } from "vitest";
import {
  mayBeSoldParcel,
  provenHistory,
  soldParcels,
  type ProvenParcelReference,
} from "./proven-parcels";
import { officialDvfCommuneCode } from "./sources";

const sold = (
  reference: ProvenParcelReference,
  communeCode: string | null = "33063",
  postalCode = "33000",
) =>
  soldParcels([reference], {
    communeCode,
    officialCommuneCode: (code) => officialDvfCommuneCode(code, postalCode),
  });

describe("soldParcels", () => {
  it("écrit la référence comme dans un identifiant cadastral", () => {
    expect(sold({ section: "A", number: "12" })).toEqual([
      { commune: "33063", prefix: null, sectionNumber: "0A0012" },
    ]);
    expect(sold({ codeInsee: "2A004", prefix: "844", section: "AN", number: "0112" })).toEqual([
      { commune: "2A004", prefix: "844", sectionNumber: "AN0112" },
    ]);
  });

  it.each([
    ["75056", "75004", "75104"],
    ["69123", "69003", "69383"],
    ["13055", "13013", "13213"],
  ])("porte le code de l'arrondissement : %s, %s", (city, postalCode, commune) => {
    expect(sold({ section: "AE", number: "3" }, city, postalCode)).toMatchObject([{ commune }]);
  });

  it.each([
    ["75056", "75116"],
    ["75056", "75000"],
    ["69123", "69000"],
    ["13055", "13000"],
  ])("ne donne rien sans arrondissement : %s, %s", (city, postalCode) => {
    expect(sold({ section: "AE", number: "3" }, city, postalCode)).toEqual([]);
  });

  it("ne donne rien sans commune sûre ni pour une référence incomplète", () => {
    expect(sold({ section: "AB", number: "12" }, null)).toEqual([]);
    expect(sold({ section: "", number: "12" })).toEqual([]);
    expect(sold({ section: "AB", number: "" })).toEqual([]);
    expect(sold({ section: "AB", number: "12 bis" })).toEqual([]);
  });
});

describe("provenHistory", () => {
  const sale = (parcelId: string) => ({
    parcelId,
    date: "2024-01-01",
    totalPrice: 100_000,
    surface: 50,
    pricePerM2: 2_000,
    type: "Maison",
  });
  const toulouse = (prefix: string | null) => ({
    commune: "31555",
    prefix,
    sectionNumber: "AN0112",
  });
  const noCheck = vi.fn(async () => {
    throw new Error("aucune vérification attendue");
  });

  it("avec son préfixe, la référence prouve la parcelle sans appel", async () => {
    const other = sale("31555829AN0112");
    expect(mayBeSoldParcel(other.parcelId, [toulouse("844")])).toBe(false);
    const history = await provenHistory([sale("31555844AN0112")], [toulouse("844")], noCheck);
    expect(history.sales).toHaveLength(1);
    expect(history.sales[0]).not.toHaveProperty("parcelId");
    expect(await provenHistory([], [toulouse("844")], noCheck)).toEqual({
      proven: true,
      sales: [],
    });
  });

  it("sans préfixe, il faut une vente et une référence unique au cadastre", async () => {
    expect(await provenHistory([], [toulouse(null)], noCheck)).toEqual({
      proven: false,
      sales: [],
    });
    const sales = [sale("31555829AN0112"), sale("31555829AN0112")];
    const check = vi.fn(async () => false);
    expect(await provenHistory(sales, [toulouse(null)], check)).toEqual({
      proven: false,
      sales: [],
    });
    expect(check.mock.calls).toEqual([["31555829AN0112"]]);
    const unique = await provenHistory(sales, [toulouse(null)], async () => true);
    expect(unique).toMatchObject({ proven: true, sales: [{}, {}] });
  });

  it("une vente groupée n'est retenue que si toutes ses parcelles sont vendues", () => {
    const parcels = [toulouse("844"), { commune: "31555", prefix: "844", sectionNumber: "AN0113" }];
    expect(mayBeSoldParcel("31555844AN0112+31555844AN0113", parcels)).toBe(true);
    expect(mayBeSoldParcel("31555844AN0112+31555844AN0114", parcels)).toBe(false);
    expect(mayBeSoldParcel("31555844AN0112", [])).toBe(false);
  });
});
