import { readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Le titre stocké d'une vente (`sale.title`) est fabriqué par le pipeline ou repris de la source : il
 * peut redire un champ que la relecture IA retient (type, surface) ou ce que l'offre réserve
 * (occupation, adresse). L'interface affiche le titre court de `saleHeading` (`@/lib/sale-heading`).
 *
 * Ce test lit `src/components`, `src/app` et `src/hooks` (hors administration et hors tests) avec le
 * vérificateur de types de TypeScript, et relève dans chaque fichier :
 * - toute lecture de `title` sur une valeur dont le type décrit une vente (un `id`, un `title` et une
 *   mise à prix ou une date de vente : `AuctionSale` comme les résumés qu'envoie le serveur), quelle
 *   que soit l'écriture (`sale.title`, `sale?.title`, `sale!.title`, `sale["title"]`, conversion,
 *   indice, déstructuration) ;
 * - tout lien vers `src/lib/sale-title.ts` (`saleDisplayTitle`, `cleanSaleTitle`) : import, réexport,
 *   import dynamique ou `require`, par alias ou chemin relatif, et tout appel de ses fonctions, même
 *   reçues par un autre module.
 * La liste exacte de chaque fichier doit être celle des exceptions ci-dessous.
 */
const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "../..");
const SCANNED = ["src/components", "src/app", "src/hooks"];
const SALE_TITLE_MODULE = join(ROOT, "src/lib/sale-title.ts");

/**
 * Exceptions voulues, avec ce qui les rend sûres ou ce qui reste à faire. Un fichier corrigé sort de
 * la liste, une lecture ajoutée à un fichier listé fait échouer le test.
 */
const ALLOWED: Record<string, { why: string; reads: string[] }> = {
  "src/components/InvestorOnboarding.tsx": {
    why:
      "Sûr : vente proposée à la fin de l'inscription, lue par la recherche publique d'aperçu " +
      "(`/api/catalogue/preview`, fonction `search_auction_sales_preview_v3`), qui ne renvoie pas de " +
      "titre : `saleDisplayTitle` retombe sur le type du bien. Aucune relecture ne vaut pour la vue " +
      "publique. À faire : `saleHeading(sale, NOTHING_BLOCKED)` au lieu de `saleDisplayTitle`.",
    reads: [
      'import { saleDisplayTitle } from "@/lib/sale-title";',
      "saleDisplayTitle(suggestedSale)",
    ],
  },
  "src/components/AlertNotificationPanel.tsx": {
    why:
      "Pas sûr : titre stocké de la vente, figé dans l'instantané de la notification à l'envoi de " +
      "l'alerte (`src/lib/alert-notifications.ts:776` lit `notification_snapshot.sale.title`), sans " +
      "titre court ni relecture. À faire côté serveur : enregistrer dans l'instantané le titre court " +
      "sans les champs retenus.",
    reads: [
      'import { cleanSaleTitle } from "@/lib/sale-title";',
      "cleanSaleTitle(notification.saleTitle)",
    ],
  },
  "src/components/ComparisonsPage.tsx": {
    why:
      "Pas sûr (offre Analyse) : résumé servi par `src/lib/sale-analysis-sets.ts:558` " +
      "(`cleanSaleTitle(sale.title)`), qui ne porte ni le type ni la surface (`:541`) ; commune, mise " +
      "à prix et date sortent sans relecture. À faire côté serveur : envoyer le type et la surface au " +
      "lieu du titre, puis titrer avec `saleHeading` et la relecture des ventes de l'ensemble.",
    reads: ["sale.title"],
  },
  "src/components/search/SearchStatisticsPanel.tsx": {
    why:
      "Pas sûr (offre Analyse, explorateur DPE) : titre stocké servi par `src/lib/dpe-explorer.ts:286` " +
      "(`title: row.title`), sans relecture de ces ventes, qui ne sont pas celles de la liste. À faire : " +
      "ne plus envoyer le titre, titrer avec `saleHeading` (type et commune sont dans le résumé) et la " +
      "relecture de ces ventes, ou l'appliquer côté serveur.",
    reads: [
      'import { cleanSaleTitle } from "@/lib/sale-title";',
      "cleanSaleTitle(item.title)",
      "item.title",
    ],
  },
  "src/components/PastFollowedSales.tsx": {
    why:
      "Pas sûr : « Ventes passées » de /favoris, titre stocké figé dans l'instantané de la vente " +
      "suivie (`src/lib/followed-sale-snapshots-shared.ts:129`), sans relecture. À faire : titrer avec " +
      "`saleHeading` à partir du type et de la commune de l'instantané.",
    reads: ["snapshot.title"],
  },
  "src/app/publish/publish-page.tsx": {
    why: "Sûr : demande de publication d'un avocat, titre qu'il a saisi lui-même et que lui seul voit.",
    reads: ["request.title"],
  },
  "src/app/espace-pro/professional-workspace-page.tsx": {
    why: "Sûr : demandes de publication de l'avocat connecté, titres qu'il a saisis lui-même.",
    reads: ["request.title", "request.title"],
  },
  "src/components/sale-detail/ListingStatistics.tsx": {
    why:
      "Pas sûr (fiche, offre Analyse et annonce exemple) : autres ventes du tribunal, titre stocké " +
      "servi par `src/lib/tribunal-listing-statistics.ts:534` (`title: sale.title`), sans type ni " +
      "surface (`upcomingListingSchema`) ni relecture. À faire côté serveur : envoyer type et surface " +
      "au lieu du titre, puis titrer avec `saleHeading`.",
    reads: ["listing.title", "listing.title"],
  },
};

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "admin" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.(?:test|spec)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function compilerOptions(): ts.CompilerOptions {
  const configPath = join(ROOT, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  return { ...ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT).options, noEmit: true };
}

/** Type d'une vente : un `id`, un `title` et une mise à prix ou une date de vente. */
function describesSale(type: ts.Type, checker: ts.TypeChecker): boolean {
  return (type.isUnion() ? type.types : [type]).some((member) => {
    const has = (name: string) => checker.getPropertyOfType(member, name) !== undefined;
    return (
      has("id") &&
      has("title") &&
      ["starting_price_eur", "startingPriceEur", "sale_date", "saleDate", "saleAt"].some(has)
    );
  });
}

/** Lectures du titre stocké d'une vente dans chaque fichier lu : texte de chaque lecture. */
function storedTitleReads(): Record<string, string[]> {
  const files = SCANNED.flatMap((directory) => sourceFiles(join(ROOT, directory)));
  const options = compilerOptions();
  const program = ts.createProgram(files, options);
  const checker = program.getTypeChecker();
  const isSale = (node: ts.Node) =>
    describesSale(checker.getNonNullableType(checker.getTypeAtLocation(node)), checker);
  const isSaleTitleModule = (specifier: ts.Expression | undefined, file: string) =>
    specifier !== undefined &&
    ts.isStringLiteralLike(specifier) &&
    ts.resolveModuleName(specifier.text, file, options, ts.sys).resolvedModule?.resolvedFileName ===
      SALE_TITLE_MODULE;
  const declaredInSaleTitle = (node: ts.Identifier) => {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return Boolean(
      symbol?.declarations?.some((declaration) => {
        return resolve(declaration.getSourceFile().fileName) === SALE_TITLE_MODULE;
      }),
    );
  };
  const isTitleKey = (name: ts.Node | undefined) =>
    name !== undefined &&
    (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) &&
    name.text === "title";

  const reads: Record<string, string[]> = {};
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`Fichier non lu : ${file}`);
    const found: string[] = [];
    const report = (node: ts.Node) => found.push(node.getText(source).replace(/\s+/g, " "));
    const visit = (node: ts.Node): void => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        isSaleTitleModule(node.moduleSpecifier, file)
      ) {
        report(node);
        return;
      }
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
        isSaleTitleModule(node.arguments[0], file)
      ) {
        report(node);
      } else if (ts.isPropertyAccessExpression(node) && node.name.text === "title") {
        if (isSale(node.expression)) report(node);
      } else if (ts.isElementAccessExpression(node) && isTitleKey(node.argumentExpression)) {
        if (isSale(node.expression)) report(node);
      } else if (
        ts.isBindingElement(node) &&
        ts.isObjectBindingPattern(node.parent) &&
        isTitleKey(node.propertyName ?? node.name)
      ) {
        if (isSale(node.parent)) report(node);
      } else if (
        ts.isIdentifier(node) &&
        !ts.isImportSpecifier(node.parent) &&
        !ts.isImportClause(node.parent) &&
        !ts.isNamespaceImport(node.parent) &&
        declaredInSaleTitle(node)
      ) {
        report(ts.isCallExpression(node.parent) ? node.parent : node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (found.length) reads[relative(ROOT, file).split("\\").join("/")] = found;
  }
  return reads;
}

describe("titre stocké d'une vente dans l'interface", () => {
  it("n'est lu que par les exceptions listées, et seulement comme elles le disent", () => {
    const reads = storedTitleReads();
    const allowed = Object.fromEntries(
      Object.entries(ALLOWED).map(([file, { reads: expected }]) => [file, [...expected].sort()]),
    );
    const actual = Object.fromEntries(
      Object.entries(reads).map(([file, found]) => [file, [...found].sort()]),
    );
    expect(actual).toEqual(allowed);
  }, 120_000);
});
