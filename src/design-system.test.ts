import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

// Plafonds du cliquet, relevés le 24/10/2026 (526 couleurs brutes, puis 514 après la fiche publique, 491 le 27/10/2026,
// 381 le 07/11/2026 après la repasse design : espace compte, avocats, espace pro, fiche vente, catalogue) : à abaisser à chaque page migrée,
// jamais à relever.
const RAW_PALETTE_CLASSES_MAX = 381;
const TINY_TEXT_CLASSES_MAX = 53;
// Déclarations `font-size` de 9 à 11 px des feuilles `.module.css` (accueil et attribution Mapbox du plan cadastral ;
// les ressources sont passées à 12 px le 07/11/2026).
const TINY_TEXT_CSS_MAX = 2;

// Couleurs qui ne peuvent pas passer par une classe ou une variable CSS :
// e-mails (styles en ligne), image Open Graph, page d'erreur globale (sans feuille de style),
// styles de la carte Mapbox (valeurs JavaScript) et pages légales à contenu figé.
const EXEMPT = [
  /^src\/app\/opengraph-image\.tsx$/,
  /^src\/app\/global-error\.tsx$/,
  /^src\/app\/api\//,
  /^src\/integrations\//,
  /^src\/lib\//,
  /^src\/routes\/(legal|conditions-generales|privacy)\.tsx$/,
  /\.test\./,
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(css|tsx?)$/.test(name) ? [path] : [];
  });
}

describe("système visuel", () => {
  it("garde moins de 20 couleurs en dur hors des jetons", () => {
    const colors = new Set<string>();
    for (const path of files(join(ROOT, "src"))) {
      const rel = relative(ROOT, path);
      if (EXEMPT.some((pattern) => pattern.test(rel))) continue;
      let text = readFileSync(path, "utf8");
      if (rel === "src/styles.css") {
        // Les jetons eux-mêmes sont définis dans le premier bloc :root.
        const start = text.indexOf(":root {");
        text = text.slice(0, start) + text.slice(text.indexOf("\n}\n", start));
      }
      for (const match of text.matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)) {
        colors.add(match[0].toLowerCase());
      }
    }
    colors.delete("#ffffff");
    expect([...colors].length).toBeLessThan(20);
  });

  it("n'utilise plus le sarcelle #0f766e dans les classes ni les feuilles de style", () => {
    const offenders = files(join(ROOT, "src"))
      .filter((path) =>
        /src\/(components|routes)\/|src\/styles\.css$|src\/app\/.*page\.tsx$/.test(path),
      )
      .filter((path) => !/\.test\./.test(path) && !path.endsWith("MapPanel.tsx"))
      .filter((path) => /#0f766e/i.test(readFileSync(path, "utf8")))
      .map((path) => relative(ROOT, path));
    expect(offenders).toEqual([]);
  });

  it("interdit les couleurs [#hex] dans les classes (règle ESLint)", async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const [bad] = await eslint.lintText(
      `export const A = () => <p className="text-[#45201a] bg-[#fff]">x</p>;\n`,
      { filePath: join(ROOT, "src/components/Fake.tsx") },
    );
    expect(bad.messages.some((message) => message.ruleId === "no-restricted-syntax")).toBe(true);
    const [good] = await eslint.lintText(
      `export const A = () => <p className="text-brand-navy bg-surface-tint">x</p>;\n`,
      { filePath: join(ROOT, "src/components/Fake.tsx") },
    );
    expect(good.messages.filter((message) => message.ruleId === "no-restricted-syntax")).toEqual(
      [],
    );
  });

  // Cliquet des fondations (docs/design/fondations.md) : la dette existante est comptée et ne peut
  // que baisser. Une page migrée fait descendre ces plafonds ; une nouvelle classe brute fait
  // échouer ce test. Utiliser les jetons (danger, warning, success, info, ink-soft, line…) et
  // l'échelle de texte (12 px minimum, `text-caption` pour 13 px).
  const productionFiles = () =>
    files(join(ROOT, "src")).filter((path) => /\.tsx?$/.test(path) && !/\.test\./.test(path));
  const count = (pattern: RegExp) =>
    productionFiles().reduce(
      (total, path) => total + [...readFileSync(path, "utf8").matchAll(pattern)].length,
      0,
    );

  it("ne gagne aucune classe de couleur Tailwind brute (rouge, ambre, ardoise…)", () => {
    const raw =
      /\b(?:bg|text|border|ring|from|to|divide|outline|decoration|fill|stroke|placeholder)-(?:emerald|red|amber|green|orange|yellow|rose|sky|blue|slate|gray|zinc|teal|stone|neutral|indigo|violet|purple|pink|lime|cyan|fuchsia)-\d{2,3}\b/g;
    expect(count(raw)).toBeLessThanOrEqual(RAW_PALETTE_CLASSES_MAX);
  });

  it("ne gagne aucun texte de moins de 12 px", () => {
    expect(count(/\btext-\[(?:[0-9]|1[01])(?:\.\d+)?px\]/g)).toBeLessThanOrEqual(
      TINY_TEXT_CLASSES_MAX,
    );
  });

  it("ne gagne aucune taille de texte de moins de 12 px dans les feuilles .module.css", () => {
    const tiny = /font-size:\s*(?:[0-9]|1[01])(?:\.\d+)?px/g;
    const modules = files(join(ROOT, "src")).filter((path) => path.endsWith(".module.css"));
    const total = modules.reduce(
      (sum, path) => sum + [...readFileSync(path, "utf8").matchAll(tiny)].length,
      0,
    );
    expect(total).toBeLessThanOrEqual(TINY_TEXT_CSS_MAX);
  });

  it("ne reprend l'ancien habillage (liquid-…, glass-…) nulle part", () => {
    // Seuls le gardent la double authentification de l'administration et les textes sous empreinte, que
    // `LegalDocument.module.css` rhabille.
    const kept =
      /^src\/(components\/admin\/AdminMfaGate|routes\/(legal|conditions-generales|privacy))\.tsx$/;
    const offenders = productionFiles()
      .map((path) => relative(ROOT, path))
      .filter((path) => !kept.test(path))
      .filter((path) => /\b(?:liquid|glass)-[a-z]/.test(readFileSync(join(ROOT, path), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("met tous les champs à 16 px sur téléphone : iOS zoome la page en dessous", () => {
    const css = readFileSync(join(ROOT, "src/styles.css"), "utf8");
    expect(css).toMatch(
      /@media \(max-width: 1023px\) \{\s*input,\s*select,\s*textarea \{\s*font-size: 16px;/,
    );
  });

  it("garde 44 px de haut aux actions en texte souligné", () => {
    const css = readFileSync(join(ROOT, "src/styles.css"), "utf8");
    for (const name of ["text-action", "point-tab", "field-line"]) {
      const rule = css.match(new RegExp(`\\.${name} \\{[^}]*\\}`))?.[0];
      expect(rule, name).toContain("min-height: 44px;");
    }
  });

  it("n'a plus de couche qui traduit les classes sombres de l'administration", () => {
    const css = readFileSync(join(ROOT, "src/styles.css"), "utf8");
    expect(css).not.toMatch(/\.admin-console \.(liquid-panel|border-white|text-emerald-100)/);
  });
});
