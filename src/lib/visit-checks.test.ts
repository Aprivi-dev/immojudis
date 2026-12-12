import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeVisitChecks, VISIT_CHECK_KEYS, VISIT_CHECK_VALUES } from "./visit-checks";

const MIGRATIONS = resolve("supabase/migrations");

/** La contrainte telle que la base l'a : celle de la dernière migration qui la (re)définit. */
function lastVisitChecksConstraint(): string {
  const definitions = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => readFileSync(resolve(MIGRATIONS, name), "utf8").replace(/--[^\n]*/g, ""))
    .map((sql) => /add\s+constraint\s+user_favorites_visit_checks_check\b[^;]*/i.exec(sql)?.[0])
    .filter((definition): definition is string => definition !== undefined);
  expect(definitions.length).toBeGreaterThan(0);
  return definitions[definitions.length - 1];
}

describe("réponses de « Ma liste pour la visite »", () => {
  it("garde les mêmes clés et les mêmes valeurs que la contrainte de la base", () => {
    const sql = lastVisitChecksConstraint();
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
