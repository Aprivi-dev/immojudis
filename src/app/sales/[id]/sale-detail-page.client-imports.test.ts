import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * La fiche publique reçoit la procédure de la vente déjà lue et validée là où la vente arrive
 * (`salePublicPreview`) : aucun code que le navigateur charge pour l'afficher n'importe zod, ni le
 * module de validation (`sale-procedure.ts`), ni `plans.ts`. Ils pesaient dans le JavaScript initial
 * de la fiche (`check-build-budgets.mjs`) ; zod seul, environ 64 000 octets.
 *
 * Le parcours suit, comme le bundler, les seules déclarations utilisées de chaque module (un composant
 * qui n'importe qu'un libellé d'un module n'en charge pas le reste), par les imports statiques et les
 * imports à la demande, sauf ceux de deux déclarations nommées, qui ne servent qu'aux comptes ou à une
 * vente lue par le navigateur lui-même : elles valident la donnée qu'elles lisent, là où elle arrive.
 */
const ROOT = process.cwd();
const ENTRY = "src/app/sales/[id]/sale-detail-page.tsx";
const FORBIDDEN_MODULES = ["src/lib/sale-procedure.ts", "src/lib/plans.ts"];
/** `fichier#déclaration` -> imports à la demande que le parcours ne suit pas dans cette déclaration. */
const ON_DEMAND_FOR_BROWSER_READS: Record<string, readonly string[]> = {
  // Fiches des comptes connectés : la vente y est lue par le navigateur.
  [`${ENTRY}#loadSaleViews`]: ["@/components/SimplifiedSaleDetailView"],
  // Aperçu lu par le navigateur quand le serveur n'en a pas envoyé.
  [`${ENTRY}#readSalePublicPreview`]: ["@/lib/sale-procedure"],
};
const ZOD = /^zod(?:\/|$)/;

/** Ce qu'un module importe : le nom exporté par l'autre module, `*` pour tout le module. */
type ImportedBinding = { specifier: string; name: string };

type ModuleShape = {
  imports: Map<string, ImportedBinding>;
  declarations: Map<string, ts.Node>;
  /** Nom exporté -> nom local, ou import transmis tel quel (`export { x } from`). */
  exports: Map<string, string | ImportedBinding>;
  starExports: string[];
  /** Instructions exécutées au chargement du module, quoi qu'on en importe. */
  sideEffects: ts.Node[];
  sideEffectImports: string[];
};

const shapes = new Map<string, ModuleShape>();

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind);
}

function shapeOf(file: string): ModuleShape {
  const cached = shapes.get(file);
  if (cached) return cached;
  const source = ts.createSourceFile(
    file,
    readFileSync(join(ROOT, file), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const shape: ModuleShape = {
    imports: new Map(),
    declarations: new Map(),
    exports: new Map(),
    starExports: [],
    sideEffects: [],
    sideEffectImports: [],
  };
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const specifier = (statement.moduleSpecifier as ts.StringLiteral).text;
      const clause = statement.importClause;
      if (!clause) shape.sideEffectImports.push(specifier);
      if (!clause || clause.isTypeOnly) continue;
      if (clause.name) shape.imports.set(clause.name.text, { specifier, name: "default" });
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        shape.imports.set(bindings.name.text, { specifier, name: "*" });
      } else if (bindings) {
        for (const element of bindings.elements) {
          if (element.isTypeOnly) continue;
          const name = (element.propertyName ?? element.name).text;
          shape.imports.set(element.name.text, { specifier, name });
        }
      }
    } else if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier
        ? (statement.moduleSpecifier as ts.StringLiteral).text
        : null;
      const clause = statement.exportClause;
      if (!clause && specifier) shape.starExports.push(specifier);
      else if (clause && ts.isNamespaceExport(clause) && specifier) {
        shape.exports.set(clause.name.text, { specifier, name: "*" });
      } else if (clause && ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          if (element.isTypeOnly) continue;
          const local = (element.propertyName ?? element.name).text;
          shape.exports.set(element.name.text, specifier ? { specifier, name: local } : local);
        }
      }
    } else if (ts.isExportAssignment(statement)) {
      shape.declarations.set("default", statement.expression);
      shape.exports.set("default", "default");
    } else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
      const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
      const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
      const name = statement.name?.text ?? "default";
      shape.declarations.set(name, statement);
      if (exported) shape.exports.set(isDefault ? "default" : name, name);
    } else if (ts.isVariableStatement(statement) || ts.isEnumDeclaration(statement)) {
      const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
      const names = ts.isEnumDeclaration(statement)
        ? [statement.name.text]
        : statement.declarationList.declarations.flatMap((declaration) =>
            ts.isIdentifier(declaration.name) ? [declaration.name.text] : [],
          );
      for (const name of names) {
        shape.declarations.set(name, statement);
        if (exported) shape.exports.set(name, name);
      }
    } else if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) {
      shape.sideEffects.push(statement);
    }
  }
  shapes.set(file, shape);
  return shape;
}

/** Noms de valeurs et imports à la demande qu'une déclaration utilise (les types sont ignorés). */
function usesOf(node: ts.Node): { names: Set<string>; onDemand: string[] } {
  const names = new Set<string>();
  const onDemand: string[] = [];
  const visit = (child: ts.Node) => {
    if (
      ts.isTypeNode(child) ||
      ts.isInterfaceDeclaration(child) ||
      ts.isTypeAliasDeclaration(child)
    )
      return;
    if (ts.isIdentifier(child)) names.add(child.text);
    if (
      ts.isCallExpression(child) &&
      child.expression.kind === ts.SyntaxKind.ImportKeyword &&
      child.arguments[0] &&
      ts.isStringLiteral(child.arguments[0])
    ) {
      onDemand.push(child.arguments[0].text);
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return { names, onDemand };
}

/** Fichier TypeScript du dépôt désigné par l'import, ou `null` (paquet, feuille de style…). */
function resolveImport(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? join(ROOT, "src", specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(ROOT, dirname(from), specifier)
      : null;
  if (!base) return null;
  const candidate = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ].find((path) => /\.tsx?$/.test(path) && existsSync(path) && statSync(path).isFile());
  return candidate ? relative(ROOT, candidate).replaceAll("\\", "/") : null;
}

/**
 * Ce que le navigateur charge depuis `entry` : chaque module atteint avec le chemin qui y mène, et
 * les chemins qui y utilisent zod. Sans `followOnDemand`, seuls les imports statiques sont suivis :
 * ce qui arrive avec le morceau de `entry` lui-même.
 */
function clientCode(
  entry: string,
  { followOnDemand }: { followOnDemand: boolean },
): { modules: Map<string, string[]>; zod: Set<string> } {
  const modules = new Map<string, string[]>([[entry, [entry]]]);
  const zod = new Set<string>();
  const done = new Set<string>();
  const queue: Array<{ file: string; name: string }> = [{ file: entry, name: "*" }];

  const request = (from: string, specifier: string, name: string) => {
    if (ZOD.test(specifier)) {
      zod.add([...(modules.get(from) as string[]), specifier].join(" -> "));
      return;
    }
    const target = resolveImport(from, specifier);
    if (!target) return;
    if (!modules.has(target)) modules.set(target, [...(modules.get(from) as string[]), target]);
    queue.push({ file: target, name });
  };

  while (queue.length > 0) {
    const { file, name } = queue.shift() as { file: string; name: string };
    const shape = shapeOf(file);
    const locals: string[] = [];
    if (!done.has(`${file}#load`)) {
      done.add(`${file}#load`);
      for (const specifier of shape.sideEffectImports) request(file, specifier, "*");
      shape.sideEffects.forEach((_, index) => locals.push(`#${index}`));
    }
    const key = `${file}#${name}`;
    if (!done.has(key)) {
      done.add(key);
      const exported = name === "*" ? [...shape.exports.keys()] : [name];
      for (const exportedName of exported) {
        const target = shape.exports.get(exportedName);
        if (typeof target === "string") locals.push(target);
        else if (target) request(file, target.specifier, target.name);
        else if (name !== "*") {
          for (const specifier of shape.starExports) request(file, specifier, exportedName);
        }
      }
      if (name === "*") for (const specifier of shape.starExports) request(file, specifier, "*");
    }
    while (locals.length > 0) {
      const local = locals.pop() as string;
      const localKey = `${file}#local:${local}`;
      if (done.has(localKey)) continue;
      done.add(localKey);
      const node = local.startsWith("#")
        ? shape.sideEffects[Number(local.slice(1))]
        : shape.declarations.get(local);
      if (!node) continue;
      const { names, onDemand } = usesOf(node);
      for (const used of names) {
        const binding = shape.imports.get(used);
        if (binding) request(file, binding.specifier, binding.name);
        else if (shape.declarations.has(used)) locals.push(used);
      }
      for (const specifier of followOnDemand ? onDemand : []) {
        const skipped = ON_DEMAND_FOR_BROWSER_READS[`${file}#${local}`] ?? [];
        if (!skipped.includes(specifier)) request(file, specifier, "*");
      }
    }
  }
  return { modules, zod };
}

describe("JavaScript de la fiche publique", () => {
  const { modules, zod } = clientCode(ENTRY, { followOnDemand: true });

  it("parcourt bien les composants de la fiche publique", () => {
    expect(modules.has("src/components/SalePublicPreview.tsx")).toBe(true);
    expect(modules.has("src/components/SaleProcedureBadge.tsx")).toBe(true);
    expect(modules.has("src/components/SalePublicChecks.tsx")).toBe(true);
    expect(modules.has("src/lib/seo.ts")).toBe(true);
    expect(modules.has("src/lib/sale-procedure-labels.ts")).toBe(true);
  });

  it.each(FORBIDDEN_MODULES)("n'importe pas %s", (forbidden) => {
    expect(modules.get(forbidden)?.join(" -> ")).toBeUndefined();
  });

  it("n'utilise pas zod", () => {
    expect([...zod]).toEqual([]);
  });
});

/**
 * Les blocs des démarches réservés aux comptes connectés (calendrier de libération, tenue de la
 * vente) ne s'importent que depuis `TribunalSaleSignedInBlocks`, chargé à la demande : un import
 * statique ailleurs dans le code de la fiche les ferait revenir dans le JavaScript commun des fiches.
 */
describe("JavaScript commun des fiches", () => {
  const SIGNED_IN_ONLY = [
    "src/components/sale-detail/ReleaseCalendarSection.tsx",
    "src/components/sale-detail/AudienceOutlookSection.tsx",
  ];
  const views = clientCode("src/components/SimplifiedSaleDetailView.tsx", {
    followOnDemand: false,
  }).modules;
  const page = clientCode(ENTRY, { followOnDemand: false }).modules;

  it("parcourt bien les vues de la fiche", () => {
    expect(views.has("src/components/sale-detail/SaleDetailStepsSection.tsx")).toBe(true);
  });

  it.each(SIGNED_IN_ONLY)(
    "n'importe pas %s sans passer par un chargement à la demande",
    (block) => {
      expect(views.get(block)?.join(" -> ")).toBeUndefined();
      expect(page.get(block)?.join(" -> ")).toBeUndefined();
    },
  );
});
