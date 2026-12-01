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

  // Revue du 01/12/2026 : la date d'un bail dit quand il a été signé, pas une valeur rapportée ou périmée.
  it.each<[string, string, unknown]>([
    ["Le bien est loué suivant bail du 01/03/2020.", "loué", "rented"],
    ["Le logement est loué selon bail du 01/03/2020 moyennant un loyer mensuel.", "loué", "rented"],
    ["Le bien est loué suivant bail en date du 1er mars 2020.", "loué", "rented"],
    ["Le bien est loué suivant bail daté du 01.03.2020.", "loué", "rented"],
    ["Le bien est loué selon le bail de 2020.", "loué", "rented"],
    ["Le bien est occupé suivant bail du 01/03/2020.", "occupé", "occupied"],
  ])("« %s » : bail daté, l'occupation est lue", (text, token, value) => {
    expect(reasonsOf(text, token, "occupancy_status", value)).not.toContain(
      "reported_or_comparison",
    );
  });

  it.each<[string, string, unknown]>([
    // Relecture de la PR #601 : un bail daté qui ouvre la phrase fonde l'état, sa date compte.
    ["D'après le bail de 2015, le bien est loué.", "loué", "rented"],
    ["Selon le bail du 01/03/2015, le logement est occupé.", "occupé", "occupied"],
    ["Le bien est loué suivant l'ancien bail du 01/03/2020.", "loué", "rented"],
    // L'état doit être le mot entier juste avant l'introducteur du bail daté.
    [
      "Le garage attenant est loué, et d'après le bail de 2015 le logement est occupé par le preneur.",
      "occupé",
      "occupied",
    ],
    [
      "Le bailleur souhaite louer le garage ; selon le bail du 01/03/2011, le logement est loué au preneur.",
      "loué au",
      "rented",
    ],
    [
      "Le logement occupé par les preneurs, d'après le bail de 2009, est loué moyennant un loyer de 500 euros.",
      "loué moyennant",
      "rented",
    ],
    ["Selon le bail du 01/03/2020, le bien est libre de toute occupation.", "libre", "vacant"],
  ])("« %s » : bail ancien ou libre, valeur rapportée", (text, token, value) => {
    expect(reasonsOf(text, token, "occupancy_status", value)).toContain("reported_or_comparison");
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
