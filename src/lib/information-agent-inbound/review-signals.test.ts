import { describe, expect, it } from "vitest";
import { reviewStatement } from "@/lib/information-agent-inbound/review-signals";

/** Motifs de la phrase qui porte `value` (même lecture que le worker Python, `review_statement`). */
function reasonsOf(text: string, value: string, factKey = "occupancy_status") {
  const start = text.indexOf(value);
  return reviewStatement(text, [start, start + value.length], factKey).reasons;
}

describe("valeur rapportée : un bail fait foi (revue du 30/11/2026)", () => {
  it.each([
    "Le bien est loué suivant bail du 1er mars 2020.",
    "Le bien est loué selon bail d'habitation.",
    "Le bien est loué selon un bail d'habitation consenti au débiteur.",
    "Le bien est loué suivant contrat de location du 1er mars 2020.",
  ])("« %s » dit l'occupation, sans motif de valeur rapportée", (text) => {
    expect(reasonsOf(text, "loué")).not.toContain("reported_or_comparison");
  });

  it.each([
    "Selon les renseignements recueillis, le bien est loué.",
    "D'après le débiteur, le bien est loué.",
    "Selon le voisin, le bien est loué.",
  ])("« %s » reste une valeur rapportée", (text) => {
    expect(reasonsOf(text, "loué")).toContain("reported_or_comparison");
  });
});
