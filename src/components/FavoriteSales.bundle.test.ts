import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/**
 * Fichier visé par un import en `@/` ou relatif, ou null s'il n'existe pas. Un fichier TypeScript est
 * renvoyé pour être lu à son tour ; un autre fichier existant (CSS, JSON…) est une feuille.
 */
function resolveImport(base: string): { file: string; parse: boolean } | null {
  const withoutJs = base.endsWith(".js")
    ? [base.slice(0, -3) + ".ts", base.slice(0, -3) + ".tsx"]
    : [];
  const typescript = [base, base + ".ts", base + ".tsx", base + "/index.ts", base + "/index.tsx"]
    .filter((candidate) => /\.tsx?$/u.test(candidate))
    .concat(withoutJs)
    .find(isFile);
  if (typescript) return { file: typescript, parse: true };
  return isFile(base) ? { file: base, parse: false } : null;
}

/**
 * Modules du dépôt atteints depuis `entry` par ses imports, statiques ou à la demande (`import()`),
 * hors imports de types seuls. Un module chargé à la demande depuis un fichier que plusieurs pages
 * importent est recopié pour chacune (voir le piège noté dans `scripts/check-build-budgets.mjs`) :
 * il compte donc comme atteint. Un import en `@/` ou relatif qui ne mène à aucun fichier est rendu
 * dans `unresolved` : le parcours ne l'ignore pas.
 */
function reachableModules(entry: string): { reached: Set<string>; unresolved: string[] } {
  const seen = new Set<string>();
  const unresolved: string[] = [];
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    const specifiers = [
      ...source.matchAll(/^\s*(?:import|export)\s+(?!type\s)[^"';]*?from\s*["']([^"']+)["']/gmu),
      ...source.matchAll(/^\s*import\s+["']([^"']+)["']/gmu),
      ...source.matchAll(/import\(\s*(?:\/\*(?:[^*]|\*(?!\/))*\*\/\s*)*["']([^"']+)["']\s*[,)]/gu),
    ].map((match) => match[1]!);
    for (const specifier of specifiers) {
      const base = specifier.startsWith("@/")
        ? join("src", specifier.slice(2))
        : specifier.startsWith(".")
          ? join(dirname(file), specifier)
          : null;
      if (!base) continue;
      const resolved = resolveImport(base);
      if (!resolved) unresolved.push(`${relative(".", file)} : « ${specifier} »`);
      else if (resolved.parse) pending.push(resolved.file);
    }
  }
  const reached = new Set([...seen].map((file) => relative(".", file).split("\\").join("/")));
  return { reached, unresolved };
}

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
