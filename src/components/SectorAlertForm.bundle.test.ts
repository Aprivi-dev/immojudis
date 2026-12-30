import { describe, expect, it } from "vitest";
import { reachableModules } from "@/test/reachable-modules";

/**
 * Le formulaire se charge à la demande sur des pages publiques : il lit les critères d'une recherche,
 * jamais des ventes. Un import du moteur de recherche en recopierait le code avec lui.
 */
describe("formulaire d'alerte : JavaScript chargé", () => {
  it.each(["src/components/SectorAlertForm.tsx", "src/components/CreateAlertPage.tsx"])(
    "%s n'atteint pas le moteur de recherche",
    (entry) => {
      const { reached, unresolved } = reachableModules(entry);
      expect(unresolved, "imports que le parcours ne sait pas résoudre").toEqual([]);
      expect(reached.has("src/hooks/use-create-alert.ts")).toBe(true);
      expect(reached.has("src/lib/search/alert-from-search.ts")).toBe(true);
      for (const module of [
        "search/search-filters.ts",
        "search/search-service.ts",
        "search/points-to-verify.ts",
        "sale-procedure.ts",
        "profitability.ts",
        "geo.ts",
      ]) {
        expect(reached.has(`src/lib/${module}`), module).toBe(false);
      }
    },
  );
});
