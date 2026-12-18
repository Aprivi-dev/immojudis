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
 * vérificateur de types de TypeScript. Une valeur est une vente quand son type a un `title` déclaré
 * dans `src/lib/types.ts` (`AuctionSale` et ses dérivés : `Pick`, `Omit`, reste d'une
 * déstructuration…) ou dans `src/lib/sale-unlocks.ts`, ou quand il a un `id`, un `title` et une mise
 * à prix ou une date de vente (les résumés qu'envoie le serveur). `src/lib/sale-unlocks.ts` ne
 * déclare plus de `title` ; il reste dans la liste par prévention, pour qu'un titre qui y reviendrait
 * soit vu. Il relève dans chaque fichier :
 * - toute lecture de `title` sur une vente : `sale.title`, `sale?.title`, `sale!.title`,
 *   `sale["title"]`, `sale[k]` quand `k` vaut `"title"` pour le vérificateur, déstructuration ;
 * - toute conversion d'une vente (`as`, `<T>`) vers `any`, `unknown` ou un type dont le `title` est
 *   déclaré ailleurs ;
 * - toute vente étalée dans un élément JSX (`{...sale}`) qui accepte un `title` (composant ou balise) ;
 * - tout lien vers `src/lib/sale-title.ts` (`saleDisplayTitle`, `cleanSaleTitle`) : import, réexport,
 *   import dynamique ou `require`, par alias ou chemin relatif, et tout appel de ses fonctions, même
 *   reçues par un autre module.
 * Il ne voit pas une vente lue sans son type de vente : `Reflect.get`, `Object.entries` ou
 * `Object.values`, `JSON.stringify`, une vente rangée dans une variable ou un paramètre `any` ou
 * `unknown`, une vente passée à une fonction ou à un composant qui lit `title` sous un type à lui
 * (paramètre générique compris), ni ce que lisent les modules de `src/lib`.
 * Deux faux positifs connus : un objet `{ id, title, saleDate }` qui n'est pas une vente est pris pour
 * un résumé de vente ; `<X {...sale} title={…} />` est relevé même quand le `title` donné après
 * l'étalement remplace celui de la vente.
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
      "(`/api/catalogue/preview`, fonctions `search_auction_sales_preview_v3` et `…_v4` lues par " +
      "`src/lib/search/preview-search.ts`), qui ne renvoient pas de " +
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
      "l'alerte (`notificationRowToSummary` de `src/lib/alert-notifications.ts` lit " +
      "`notification_snapshot.sale.title`), sans " +
      "titre court ni relecture. À faire côté serveur : enregistrer dans l'instantané le titre court " +
      "sans les champs retenus.",
    reads: [
      'import { cleanSaleTitle } from "@/lib/sale-title";',
      "cleanSaleTitle(notification.saleTitle)",
    ],
  },
  "src/components/ComparisonsPage.tsx": {
    why:
      "Pas sûr (offre Analyse) : résumé servi par `fetchSaleSummaries` de " +
      "`src/lib/sale-analysis-sets.ts` (`cleanSaleTitle(sale.title)`), qui ne lit ni le type ni la " +
      "surface ; commune, mise " +
      "à prix et date sortent sans relecture. À faire côté serveur : envoyer le type et la surface au " +
      "lieu du titre, puis titrer avec `saleHeading` et la relecture des ventes de l'ensemble.",
    reads: ["sale.title"],
  },
  "src/components/search/SearchStatisticsPanel.tsx": {
    why:
      "Pas sûr (offre Analyse, explorateur DPE) : titre stocké servi par `rowToDpeItem` de " +
      "`src/lib/dpe-explorer.ts` (`title: row.title`), sans relecture de ces ventes, qui ne sont " +
      "pas celles de la liste. À faire : " +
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
      "suivie (`toFollowedSaleSnapshot` de `src/lib/followed-sale-snapshots-shared.ts`), sans " +
      "relecture. À faire : titrer avec " +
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
      "servi par `buildTribunalListingStatistics` de `src/lib/tribunal-listing-statistics.ts` " +
      "(`title: sale.title`), sans type ni " +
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

/** Fichiers où le `title` d'une vente est déclaré (`AuctionSale`, résumés des ventes débloquées). */
const SALE_DECLARATIONS = new Set(
  ["src/lib/types.ts", "src/lib/sale-unlocks.ts"].map((file) => join(ROOT, file)),
);

function declaredIn(symbol: ts.Symbol | undefined, files: ReadonlySet<string>): boolean {
  return Boolean(
    symbol?.declarations?.some((declaration) =>
      files.has(resolve(declaration.getSourceFile().fileName)),
    ),
  );
}

/** Lectures du titre stocké d'une vente dans chaque fichier lu : texte de chaque lecture. */
function storedTitleReads(): Record<string, string[]> {
  const files = SCANNED.flatMap((directory) => sourceFiles(join(ROOT, directory)));
  const options = compilerOptions();
  const program = ts.createProgram(files, options);
  const checker = program.getTypeChecker();
  const saleTitleModule = new Set([SALE_TITLE_MODULE]);

  const titleOf = (type: ts.Type) => checker.getPropertyOfType(type, "title");
  /** Le type décrit une vente : `title` déclaré sur une vente, ou `id` + `title` + prix ou date. */
  const describesSale = (type: ts.Type): boolean =>
    (type.isUnion() ? type.types : [type]).some((member) => {
      const title = titleOf(member);
      if (!title) return false;
      if (declaredIn(title, SALE_DECLARATIONS)) return true;
      const has = (name: string) => checker.getPropertyOfType(member, name) !== undefined;
      return (
        has("id") &&
        ["starting_price_eur", "startingPriceEur", "sale_date", "saleDate", "saleAt"].some(has)
      );
    });
  const isSale = (node: ts.Node) =>
    describesSale(checker.getNonNullableType(checker.getTypeAtLocation(node)));
  /** Le type attendu accepte un `title` qui n'est pas celui d'une vente (ou n'importe quoi). */
  const takesForeignTitle = (type: ts.Type | undefined): boolean => {
    if (!type) return false;
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
    return (type.isUnion() ? type.types : [type]).some((member) => {
      const title = titleOf(member);
      return title !== undefined && !declaredIn(title, SALE_DECLARATIONS);
    });
  };
  /** Clé calculée (`sale["title"]`, `sale[k]`) : vaut `"title"` pour le vérificateur. */
  const isTitleExpression = (key: ts.Expression) => {
    if (ts.isStringLiteralLike(key)) return key.text === "title";
    const type = checker.getTypeAtLocation(key);
    return type.isStringLiteral() && type.value === "title";
  };
  /** Nom de propriété d'une déstructuration (`{ title }`, `{ title: t }`, `{ ["title"]: t }`). */
  const isTitleKey = (name: ts.PropertyName | ts.BindingName) => {
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text === "title";
    return ts.isComputedPropertyName(name) && isTitleExpression(name.expression);
  };
  const isSaleTitleModule = (specifier: ts.Expression | undefined, file: string) =>
    specifier !== undefined &&
    ts.isStringLiteralLike(specifier) &&
    ts.resolveModuleName(specifier.text, file, options, ts.sys).resolvedModule?.resolvedFileName ===
      SALE_TITLE_MODULE;
  const declaredInSaleTitle = (node: ts.Identifier) => {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return declaredIn(symbol, saleTitleModule);
  };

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
        if (
          isSale(node.expression) ||
          declaredIn(checker.getSymbolAtLocation(node.name), SALE_DECLARATIONS)
        ) {
          report(node);
        }
      } else if (ts.isElementAccessExpression(node) && isTitleExpression(node.argumentExpression)) {
        if (isSale(node.expression)) report(node);
      } else if (
        ts.isBindingElement(node) &&
        ts.isObjectBindingPattern(node.parent) &&
        !node.dotDotDotToken &&
        isTitleKey(node.propertyName ?? node.name)
      ) {
        if (isSale(node.parent)) report(node);
      } else if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
        if (isSale(node.expression) && takesForeignTitle(checker.getTypeFromTypeNode(node.type))) {
          report(node);
        }
      } else if (ts.isJsxSpreadAttribute(node)) {
        const accepted = checker.getContextualType(node.parent);
        if (isSale(node.expression) && accepted && titleOf(accepted)) report(node);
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
