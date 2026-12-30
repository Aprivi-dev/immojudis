import { describe, expect, it } from "vitest";
import { reachableModules } from "@/test/reachable-modules";

describe("/favoris : JavaScript de la page", () => {
  it("n'atteint ni les vues compactes de /sales (tableau, liste dense), ni la liste qui les charge", () => {
    const { reached, unresolved } = reachableModules("src/app/favoris/page.tsx");
    expect(unresolved, "imports que le parcours ne sait pas résoudre").toEqual([]);
    expect(reached.has("src/components/search/SearchResults.tsx")).toBe(true);
    for (const module of [
      "SearchResultsList.tsx",
      "CompactResults.tsx",
      "SearchResultsTable.tsx",
      "SearchResultsDenseList.tsx",
      "listing-row-facts.ts",
    ]) {
      expect(reached.has(`src/components/search/${module}`), module).toBe(false);
    }
  });
});
