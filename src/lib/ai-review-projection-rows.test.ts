import { describe, expect, it } from "vitest";
import { canonicalMismatchKeys } from "./ai-review-projection-rows";

const saleId = "sale-1";

/** La valeur relue de ce champ correspond-elle à la valeur canonique de la vente ? */
function matches(fieldKey: string, reviewedValue: unknown, sale: Record<string, unknown>) {
  const mismatches = canonicalMismatchKeys(
    [],
    [
      {
        auction_sale_id: saleId,
        field_key: fieldKey,
        is_publishable: true,
        value_jsonb: reviewedValue,
      },
    ],
    [{ id: saleId, ...sale }],
  );
  return !mismatches.has(`${saleId}:${fieldKey}`);
}

const saleDateMatches = (reviewedValue: unknown, canonicalSaleDate: unknown) =>
  matches("sale.sale_date", reviewedValue, { sale_date: canonicalSaleDate });

describe("canonicalMismatchKeys : date de la vente", () => {
  it.each([
    ["hiver", "2026-01-15", "2026-01-14T23:00:00+00:00"],
    ["été", "2026-07-15", "2026-07-14T22:00:00+00:00"],
  ])(
    "une date de vente à minuit heure de Paris (%s) correspond à la valeur relue du même jour",
    (_season, reviewed, canonical) => {
      expect(saleDateMatches(reviewed, canonical)).toBe(true);
    },
  );

  it("une vente la veille au soir, heure de Paris, ne correspond pas au lendemain", () => {
    expect(saleDateMatches("2026-01-15", "2026-01-14T22:59:00+00:00")).toBe(false);
    expect(saleDateMatches("2026-07-15", "2026-07-14T21:59:00+00:00")).toBe(false);
  });

  it("une date seule des deux côtés correspond", () => {
    expect(saleDateMatches("2026-01-15", "2026-01-15")).toBe(true);
    expect(saleDateMatches("2026-01-15", "2026-01-16")).toBe(false);
  });

  it("une date sans heure connue, enregistrée à minuit UTC, garde son jour", () => {
    expect(saleDateMatches("2026-01-15", "2026-01-15T00:00:00+00:00")).toBe(true);
  });

  it.each([
    ["valeur relue illisible", "pas une date", "2026-01-14T23:00:00+00:00"],
    ["valeur relue au format français", "15/01/2026", "2026-01-14T23:00:00+00:00"],
    ["valeur relue hors calendrier", "2026-02-30", "2026-03-01T23:00:00+00:00"],
    ["valeur relue non textuelle", 20260115, "2026-01-14T23:00:00+00:00"],
    ["valeur canonique illisible", "2026-01-15", "pas une date"],
    ["valeur canonique absente", "2026-01-15", null],
    ["instant canonique sans décalage", "2026-01-15", "2026-01-15T12:00:00"],
  ])("%s : pas de correspondance", (_case, reviewed, canonical) => {
    expect(saleDateMatches(reviewed, canonical)).toBe(false);
  });
});

describe("canonicalMismatchKeys : autres champs relus", () => {
  it("compare un texte sans tenir compte de la casse ni des espaces", () => {
    expect(matches("property.city", " paris  ", { city: "Paris" })).toBe(true);
    expect(matches("property.city", "Lyon", { city: "Paris" })).toBe(false);
  });

  it.each([
    ["property.city", "city", " ", ""],
    ["property.property_type", "property_type", "\u00a0", "  "],
    ["property.occupancy_status", "occupancy_status", true, false],
    ["property.city", "city", {}, []],
  ])(
    "%s : une valeur vide ou non textuelle des deux côtés ne correspond pas",
    (fieldKey, column, reviewed, canonical) => {
      expect(matches(fieldKey, reviewed, { [column]: canonical })).toBe(false);
    },
  );

  it("compare un nombre écrit en texte ou en nombre", () => {
    expect(matches("sale.starting_price_eur", "80000", { starting_price_eur: 80000 })).toBe(true);
    expect(matches("sale.starting_price_eur", 80000, { starting_price_eur: 80001 })).toBe(false);
  });

  it("compare la classe énergie trouvée dans les blocs de la source", () => {
    const sale = { source_blocks_by_source: { avoventes: { ges_class: "C" } } };
    expect(matches("property.source_energy_ges_class", "c", sale)).toBe(true);
    expect(matches("property.source_energy_dpe_class", "C", sale)).toBe(false);
  });

  it("un champ inconnu ne correspond pas", () => {
    expect(matches("toString", "Paris", { city: "Paris" })).toBe(false);
  });
});
