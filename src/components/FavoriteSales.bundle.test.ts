import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Modules du dépôt atteints depuis `entry` par ses imports, statiques ou à la demande (`import()`),
 * hors imports de types seuls. Un module chargé à la demande depuis un fichier que plusieurs pages
 * importent est recopié pour chacune (voir le piège noté dans `scripts/check-build-budgets.mjs`) :
 * il compte donc comme atteint.
 */
function reachableModules(entry: string): Set<string> {
  const seen = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    const specifiers = [
      ...source.matchAll(/^\s*(?:import|export)\s+(?!type\s)[^"';]*?from\s*["']([^"']+)["']/gmu),
      ...source.matchAll(/^\s*import\s+["']([^"']+)["']/gmu),
      ...source.matchAll(/import\(\s*["']([^"']+)["']\s*\)/gu),
    ].map((match) => match[1]!);
    for (const specifier of specifiers) {
      const base = specifier.startsWith("@/")
        ? join("src", specifier.slice(2))
        : specifier.startsWith(".")
          ? join(dirname(file), specifier)
          : null;
      if (!base) continue;
      const resolved = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
        .map((suffix) => base + suffix)
        .find((candidate) => /\.tsx?$/u.test(candidate) && existsSync(candidate));
      if (resolved) pending.push(resolved);
    }
  }
  return new Set([...seen].map((file) => relative(".", file).split("\\").join("/")));
}

describe("/favoris : JavaScript de la page", () => {
  it("n'atteint ni le tableau des résultats de /sales, ni la liste qui le charge", () => {
    const reached = reachableModules("src/components/FavoriteSales.tsx");
    expect(reached.has("src/components/search/SearchResults.tsx")).toBe(true);
    expect(reached.has("src/components/search/SearchResultsTable.tsx")).toBe(false);
    expect(reached.has("src/components/search/SearchResultsList.tsx")).toBe(false);
  });
});
