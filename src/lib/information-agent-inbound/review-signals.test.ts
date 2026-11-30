import { describe, expect, it } from "vitest";
import { reviewStatement } from "@/lib/information-agent-inbound/review-signals";

/** Motifs de la phrase qui porte `token` (même lecture que le worker Python, `review_statement`). */
function reasonsOf(text: string, token: string, factKey: string, value: unknown) {
  const start = text.indexOf(token);
  return reviewStatement(text, [start, start + token.length], factKey, { value }).reasons;
}

describe("valeur rapportée : un bail fait foi pour « loué » ou « occupé » seulement (revues du 30/11/2026)", () => {
  it.each([
    ["Le bien est loué suivant bail du 1er mars 2020.", "loué"],
    ["Le bien est loué selon bail d'habitation.", "loué"],
    ["D'après le bail communiqué par le locataire, le bien est loué.", "loué"],
    ["Le bien est loué suivant contrat de location du 1er mars 2020.", "loué"],
  ])("« %s » dit l'occupation", (text, token) => {
    expect(reasonsOf(text, token, "occupancy_status", "rented")).not.toContain(
      "reported_or_comparison",
    );
  });

  it.each<[string, string, string, unknown]>([
    [
      "Selon le bail produit par l'occupant, le bien est libre.",
      "libre",
      "occupancy_status",
      "vacant",
    ],
    ["Selon le bail, l'appartement mesure 65 m².", "65", "surface_m2", 65],
    [
      "Selon les renseignements recueillis, le bien est loué.",
      "loué",
      "occupancy_status",
      "rented",
    ],
    ["D'après le débiteur, le bien est loué.", "loué", "occupancy_status", "rented"],
    ["Selon le voisin, le bien est loué.", "loué", "occupancy_status", "rented"],
  ])("« %s » reste une valeur rapportée", (text, token, factKey, value) => {
    expect(reasonsOf(text, token, factKey, value)).toContain("reported_or_comparison");
  });
});
