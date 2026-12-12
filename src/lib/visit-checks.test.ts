import { describe, expect, it } from "vitest";
import { lastConstraintDefinition } from "@/test/migrations";
import { normalizeVisitChecks, VISIT_CHECK_KEYS, VISIT_CHECK_VALUES } from "./visit-checks";

describe("réponses de « Ma liste pour la visite »", () => {
  it("garde les mêmes clés et les mêmes valeurs que la contrainte de la base", () => {
    const sql = lastConstraintDefinition("user_favorites_visit_checks_check") ?? "";
    const keys = /visit_checks - array\[([^\]]*)\]/.exec(sql)?.[1];
    expect(keys?.split(",").map((key) => key.trim().replace(/^'|'$/g, ""))).toEqual([
      ...VISIT_CHECK_KEYS,
    ]);
    const values = /!\(@ == "([a-z_]+)" \|\| @ == "([a-z_]+)"\)/.exec(sql)?.slice(1);
    expect(values).toEqual([...VISIT_CHECK_VALUES]);
  });

  it("n'a aucune clé pour l'occupation", () => {
    expect(VISIT_CHECK_KEYS.filter((key) => /occup|habit/.test(key))).toEqual([]);
  });

  it("lit l'objet enregistré : une clé ou une valeur inattendue est sans réponse", () => {
    expect(
      normalizeVisitChecks({
        humidite: "vu",
        fissures: "pas_pu_voir",
        surfaces: "oui",
        electricite: true,
        occupation: "vu",
      }),
    ).toEqual({ humidite: "vu", fissures: "pas_pu_voir" });
    expect(normalizeVisitChecks(null)).toEqual({});
    expect(normalizeVisitChecks("vu")).toEqual({});
    expect(normalizeVisitChecks(["vu"])).toEqual({});
  });
});
