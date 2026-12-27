import { describe, expect, it } from "vitest";
import { nationwideAlertQuery } from "./alert-place";

describe("nationwideAlertQuery", () => {
  const alert = (criteria: object, advanced: object = {}) => ({
    city: null,
    department: null,
    watched_zone_id: null,
    ...criteria,
    advanced_criteria: { query: "maison Lyon", ...advanced },
  });

  it("rend le texte ignoré d'une alerte sans autre lieu", () => {
    expect(nationwideAlertQuery(alert({}))).toBe("maison Lyon");
    expect(nationwideAlertQuery(alert({}, { postal_code: "", tribunal: " " }))).toBe("maison Lyon");
  });

  it.each([
    ["une ville", alert({ city: "Lyon" })],
    ["un département", alert({ department: "69" })],
    ["une zone surveillée", alert({ watched_zone_id: "zone" })],
    ["un code postal", alert({}, { postal_code: "69 003" })],
    ["un tribunal", alert({}, { tribunal: "Lyon" })],
    ["un texte de département", alert({}, { query: "66, 65, 05" })],
    ["un texte de code postal", alert({}, { query: "69003" })],
    ["aucun texte", alert({}, { query: undefined })],
  ])("ne rend rien avec %s", (_place, criteria) => {
    expect(nationwideAlertQuery(criteria)).toBeNull();
  });
});
