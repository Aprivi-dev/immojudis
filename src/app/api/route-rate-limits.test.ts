import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Aucune route sans limite de débit (audit du 07/12/2026, n° 23) : chaque méthode HTTP de chaque
 * fichier `route.*` de `src/app/api` appelle un limiteur importé de `@/lib/rate-limit`, ou relève
 * d'une règle de structure (administration, cron), ou figure dans `EXEMPTIONS` avec sa raison. Une
 * route ajoutée sans limite fait échouer ce test : il faut alors la limiter, ou l'inscrire ici en
 * disant pourquoi elle n'en a pas besoin.
 *
 * Lecture par l'arbre syntaxique de TypeScript : seuls comptent les appels, dans le gestionnaire de
 * la méthode ou dans une fonction du fichier qu'il appelle ou reçoit en argument, d'un limiteur
 * importé (même renommé). Chaînes, commentaires, homonymes locaux et code de premier niveau hors du
 * gestionnaire ne comptent pas.
 *
 * Ce que le test ne prouve pas : que l'appel s'exécute (une branche jamais atteinte passe), ni qu'il
 * précède le travail coûteux (l'ordre est vérifié par les tests de comportement des routes).
 */

const API_ROOT = join(process.cwd(), "src/app/api");
const ROUTE_FILE = /^route\.[cm]?[jt]sx?$/;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const RATE_LIMIT_MODULE = "@/lib/rate-limit";
const LIMITERS = new Set([
  "enforceUserRateLimit",
  "enforceIpRateLimit",
  "enforceGlobalRateLimit",
  "enforceDailyOperationLimits",
  "tryConsumeUserRateLimit",
]);

type Exemption = {
  why: string;
  /**
   * Module (`@/lib/…`) qui applique la limite pour la route : la méthode appelle une fonction importée
   * de ce module, et cette fonction appelle le limiteur.
   */
  limitedIn?: string;
};

const OWN_ROWS =
  "Lecture ou écriture de quelques lignes du compte (bornées par la RLS, le plan ou une pagination) : aucun agrégat, aucun service externe.";
const PROFESSIONAL_SUBMISSION =
  "Dépôt d'une vente, réservé aux comptes professionnels validés par l'administration ; nombre et taille des pièces plafonnés par demande.";
const SIGNED_WEBHOOK =
  "Webhook appelé par le fournisseur, signature vérifiée avant tout traitement : pas de session, pas de compte à limiter.";

const EXEMPTIONS: Record<string, Exemption> = {
  // Comptes connectés, coût faible : les lignes du compte.
  "alerts/matches GET": { why: OWN_ROWS },
  "alerts/notifications GET": { why: OWN_ROWS },
  "alerts/notifications PATCH": { why: OWN_ROWS },
  "api-keys GET": { why: OWN_ROWS },
  "api-keys/[id] DELETE": { why: OWN_ROWS },
  "billing/opening-notification GET": { why: OWN_ROWS },
  "data-refresh GET": { why: OWN_ROWS },
  "favorites GET": { why: OWN_ROWS },
  "favorites POST": { why: OWN_ROWS },
  "favorites DELETE": { why: OWN_ROWS },
  "favorites/dossier GET": { why: OWN_ROWS },
  "favorites/dossier PUT": { why: OWN_ROWS },
  "favorites/snapshots GET": { why: OWN_ROWS },
  "favorites/snapshots PUT": { why: OWN_ROWS },
  "favorites/snapshots DELETE": { why: OWN_ROWS },
  "feature-entitlements GET": {
    why: "Droits et usage du compte, relus par l'interface à chaque page : un plafond par minute gênerait la navigation. Lectures du compte seulement.",
  },
  "investor-profile GET": { why: OWN_ROWS },
  "investor-profile PUT": { why: OWN_ROWS },
  "investor-profile DELETE": { why: OWN_ROWS },
  "lawyer-referrals GET": { why: OWN_ROWS },
  "notification-preferences GET": { why: OWN_ROWS },
  "notification-preferences PATCH": { why: OWN_ROWS },
  "privacy/requests GET": { why: OWN_ROWS },
  "property-reports GET": { why: OWN_ROWS },
  "property-reports/[id] GET": { why: OWN_ROWS },
  "property-reports/[id] DELETE": { why: OWN_ROWS },
  "property-reports/[id]/share POST": { why: OWN_ROWS },
  "property-reports/[id]/share DELETE": { why: OWN_ROWS },
  "property-reports/share-links GET": { why: OWN_ROWS },
  "publication-requests GET": { why: OWN_ROWS },
  "publication-requests POST": { why: PROFESSIONAL_SUBMISSION },
  "publication-requests PUT": { why: PROFESSIONAL_SUBMISSION },
  "publication-requests DELETE": { why: PROFESSIONAL_SUBMISSION },
  "sale-analysis-sets GET": { why: OWN_ROWS },
  "sale-analysis-sets POST": { why: OWN_ROWS },
  "sale-analysis-sets/[id] PATCH": { why: OWN_ROWS },
  "sale-analysis-sets/[id] DELETE": { why: OWN_ROWS },
  "sale-analysis-sets/[id]/share POST": { why: OWN_ROWS },
  "sale-analysis-sets/[id]/share DELETE": { why: OWN_ROWS },
  "sale-change-events GET": { why: OWN_ROWS },
  "sale-change-events PATCH": { why: OWN_ROWS },
  "sale-workspace GET": { why: OWN_ROWS },
  "sale-workspace PUT": { why: OWN_ROWS },
  "sale-workspace/collaboration GET": { why: OWN_ROWS },
  "sale-workspace/collaboration POST": { why: OWN_ROWS },
  "sale-workspace/collaboration PATCH": { why: OWN_ROWS },
  "sale-workspace/professional-pilot PUT": { why: OWN_ROWS },
  "watched-zones GET": { why: OWN_ROWS },
  "watched-zones POST": { why: OWN_ROWS },
  "watched-zones/[id] PATCH": { why: OWN_ROWS },
  "watched-zones/[id] DELETE": { why: OWN_ROWS },

  // Limitées par le module qu'elles appellent (le plafond y est décidé avec l'opération).
  "api-keys POST": { why: "Plafond journalier de création de clés.", limitedIn: "@/lib/api-keys" },
  "data-refresh POST": {
    why: "Plafonds par compte et par adresse, puis admission bornée en base.",
    limitedIn: "@/lib/data-refresh",
  },
  "information-agent/contributions/[missionId]/submit POST": {
    why: "Plafond de dépôts par dossier.",
    limitedIn: "@/lib/information-agent-contribution",
  },
  "information-agent/contributions/[missionId]/upload POST": {
    why: "Plafond de préparations de dépôt par dossier.",
    limitedIn: "@/lib/information-agent-contribution",
  },
  "lawyers/placement-events POST": {
    why: "Un événement compté par compte, emplacement et jour.",
    limitedIn: "@/lib/lawyer-placement-events",
  },
  "property-reports POST": {
    why: "Plafonds journaliers de création de rapport.",
    limitedIn: "@/lib/property-reports",
  },
  "sales/export GET": {
    why: "Plafonds par minute et journaliers de l'export CSV.",
    limitedIn: "@/lib/sale-exports",
  },
  "sales/feed GET": {
    why: "Plafonds par minute et journaliers du flux API.",
    limitedIn: "@/lib/sale-exports",
  },

  // Sans session : protégées autrement.
  "csp-report POST": {
    why: "Rapports CSP des navigateurs : taille plafonnée, journalisation échantillonnée par instance, rien n'est lu ni écrit en base.",
  },
  "email/click HEAD": {
    why: "Redirection sans lecture ni écriture ; le GET, qui écrit, est limité.",
  },
  "information-agent GET": { why: "Route retirée : répond 410 sans rien lire." },
  "information-agent POST": { why: "Route retirée : répond 410 sans rien lire." },
  "information-agent PATCH": { why: "Route retirée : répond 410 sans rien lire." },
  "information-agent/contributions/[missionId] POST": {
    why: "Jeton de la mission vérifié avant toute lecture ; une seule mission lue.",
  },
  "lawyers/cnb-redirect GET": {
    why: "Page fixe de redirection vers l'annuaire du CNB : aucune lecture, aucun appel.",
  },
  "notification-preferences/unsubscribe GET": {
    why: "Lien de désinscription signé, vérifié avant tout ; le GET n'affiche qu'une confirmation.",
  },
  "notification-preferences/unsubscribe POST": {
    why: "Lien de désinscription signé, vérifié avant toute écriture.",
  },
  "pipeline/revalidate-sale POST": {
    why: "Rappel du pipeline de données, authentifié par un secret machine.",
  },
  "stripe/webhook POST": { why: SIGNED_WEBHOOK },
  "webhooks/resend/account-emails POST": { why: SIGNED_WEBHOOK },
  "webhooks/resend/information-agent POST": { why: SIGNED_WEBHOOK },
};

/** Une liaison importée : module d'origine et nom exporté par ce module. */
type Binding = { module: string; name: string };

type ParsedModule = {
  imports: Map<string, Binding>;
  /** Fonctions et constantes de premier niveau (hors méthodes HTTP exportées), par nom. */
  declarations: Map<string, ts.Node>;
  /** Méthodes HTTP exportées : leur gestionnaire. */
  methods: Map<string, ts.Node>;
  /** Exports qui pourraient porter une méthode sans que ce test sache la lire. */
  unreadable: string[];
};

type ModuleSource = { fileName: string; text: string };
type ModuleReader = (specifier: string) => ModuleSource | undefined;

type Handler = {
  key: string;
  route: string;
  limited: boolean;
  /** Raison de la règle de structure qui couvre la méthode, s'il y en a une. */
  structural?: string;
  /** Fonctions importées que la méthode appelle (ou reçoit en argument). */
  imported: Binding[];
};

function scriptKind(fileName: string): ts.ScriptKind {
  if (fileName.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (fileName.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(fileName)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function isExported(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  );
}

function parseModule({ fileName, text }: ModuleSource): ParsedModule {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(fileName),
  );
  const parsed: ParsedModule = {
    imports: new Map(),
    declarations: new Map(),
    methods: new Map(),
    unreadable: [],
  };
  const declare = (name: string, node: ts.Node, exported: boolean) =>
    (exported && METHODS.has(name) ? parsed.methods : parsed.declarations).set(name, node);
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const element of bindings.elements) {
        parsed.imports.set(element.name.text, {
          module: statement.moduleSpecifier.text,
          name: (element.propertyName ?? element.name).text,
        });
      }
    } else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      const names =
        clause && ts.isNamedExports(clause) ? clause.elements.map((e) => e.name.text) : [];
      if (!clause || names.some((name) => METHODS.has(name))) {
        parsed.unreadable.push(statement.getText(source));
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      declare(statement.name.text, statement, isExported(statement));
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) {
          if (isExported(statement)) parsed.unreadable.push(declaration.getText(source));
        } else if (declaration.initializer) {
          declare(declaration.name.text, declaration.initializer, isExported(statement));
        }
      }
    }
  }
  return parsed;
}

/**
 * Ce qu'atteint un gestionnaire : un limiteur importé de `@/lib/rate-limit`, et les fonctions
 * importées qu'il appelle. Les fonctions du fichier qu'il appelle, ou qu'il passe en argument
 * (`apiRoute(options, gestionnaire)`), sont suivies.
 */
function reach(module: ParsedModule, start: ts.Node): { limiter: boolean; imported: Binding[] } {
  const imported: Binding[] = [];
  const seen = new Set<string>();
  let limiter = false;
  const follow = (name: string) => {
    const binding = module.imports.get(name);
    if (binding) {
      imported.push(binding);
      if (binding.module === RATE_LIMIT_MODULE && LIMITERS.has(binding.name)) limiter = true;
      return;
    }
    const declaration = module.declarations.get(name);
    if (declaration && !seen.has(name)) {
      seen.add(name);
      visit(declaration);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression)) follow(node.expression.text);
      for (const argument of node.arguments) if (ts.isIdentifier(argument)) follow(argument.text);
    }
    ts.forEachChild(node, visit);
  };
  if (ts.isIdentifier(start)) follow(start.text);
  else visit(start);
  return { limiter, imported };
}

const isBinding = (binding: Binding | undefined, module: string, name: string) =>
  binding?.module === module && binding.name === name;

/**
 * Règles de structure : une famille entière de routes, reconnue à sa forme, n'a pas de limite par
 * compte. Une route du dossier qui n'a pas cette forme n'en profite pas.
 */
const STRUCTURAL_RULES: Array<{
  why: string;
  applies: (route: string, module: ParsedModule, handler: ts.Node) => boolean;
}> = [
  {
    why: "Administration : `adminRoute` exige le rôle administrateur avant le gestionnaire ; seuls quelques comptes de confiance y accèdent.",
    applies: (route, module, handler) => {
      if (!route.startsWith("admin/") || !ts.isCallExpression(handler)) return false;
      const callee = handler.expression;
      const [options] = handler.arguments;
      return (
        ts.isIdentifier(callee) &&
        isBinding(module.imports.get(callee.text), "@/lib/admin-route-deadline", "adminRoute") &&
        options !== undefined &&
        ts.isObjectLiteralExpression(options) &&
        options.properties.some(
          (property) =>
            ts.isPropertyAssignment(property) &&
            ts.isIdentifier(property.name) &&
            property.name.text === "guard" &&
            ts.isStringLiteral(property.initializer) &&
            property.initializer.text === "admin",
        )
      );
    },
  },
  {
    why: "Cron : `runMonitoredCron` exige le secret de la plateforme ; seul l'ordonnanceur appelle.",
    applies: (route, module, handler) =>
      route.startsWith("cron/") &&
      reach(module, handler).imported.some((binding) =>
        isBinding(binding, "@/lib/cron-jobs", "runMonitoredCron"),
      ),
  },
];

function readRoute(
  route: string,
  source: ModuleSource,
): { handlers: Handler[]; unreadable: string[] } {
  const module = parseModule(source);
  const handlers = [...module.methods].map(([method, node]) => {
    const { limiter, imported } = reach(module, node);
    return {
      key: `${route} ${method}`,
      route,
      limited: limiter,
      structural: STRUCTURAL_RULES.find((rule) => rule.applies(route, module, node))?.why,
      imported,
    };
  });
  const unreadable = [...module.unreadable];
  if (handlers.length === 0) unreadable.push("aucune méthode exportée");
  return { handlers, unreadable };
}

function unlimitedHandlers(handlers: Handler[], exemptions: Record<string, Exemption>): string[] {
  return handlers
    .filter((handler) => !handler.limited && !handler.structural && !exemptions[handler.key])
    .map((handler) => handler.key);
}

function staleExemptions(handlers: Handler[], exemptions: Record<string, Exemption>): string[] {
  const byKey = new Map(handlers.map((handler) => [handler.key, handler]));
  return Object.entries(exemptions)
    .filter(([key, exemption]) => {
      const handler = byKey.get(key);
      return !handler || handler.limited || handler.structural || !exemption.why.trim();
    })
    .map(([key]) => key);
}

/**
 * Exceptions `limitedIn` sans limite réelle : la méthode doit appeler une fonction importée de ce
 * module, et cette fonction (ou une fonction du module qu'elle appelle) doit appeler le limiteur.
 */
function brokenLimitedIn(
  handlers: Handler[],
  exemptions: Record<string, Exemption>,
  readModule: ModuleReader,
): string[] {
  return Object.entries(exemptions)
    .filter(([, exemption]) => exemption.limitedIn)
    .filter(([key, exemption]) => {
      const handler = handlers.find((candidate) => candidate.key === key);
      const source = readModule(exemption.limitedIn!);
      if (!handler || !source) return true;
      const module = parseModule(source);
      return !handler.imported
        .filter((binding) => binding.module === exemption.limitedIn)
        .some((binding) => {
          const declaration = module.declarations.get(binding.name);
          return declaration !== undefined && reach(module, declaration).limiter;
        });
    })
    .map(([key]) => key);
}

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(path);
    return ROUTE_FILE.test(entry.name) ? [path] : [];
  });
}

const readRepositoryModule: ModuleReader = (specifier) => {
  const base = join(process.cwd(), "src", specifier.replace(/^@\//, ""));
  const fileName = [".ts", ".tsx", "/index.ts"]
    .map((suffix) => base + suffix)
    .find((path) => existsSync(path));
  return fileName ? { fileName, text: readFileSync(fileName, "utf8") } : undefined;
};

const routes = routeFiles(API_ROOT).map((fileName) => ({
  fileName,
  ...readRoute(relative(API_ROOT, fileName).split(sep).slice(0, -1).join("/"), {
    fileName,
    text: readFileSync(fileName, "utf8"),
  }),
}));
const handlers = routes.flatMap((route) => route.handlers);

describe("aucune route /api sans limite de débit", () => {
  it("lit toutes les routes : chaque fichier exporte au moins une méthode sous une forme reconnue", () => {
    expect(handlers.length).toBeGreaterThan(150);
    const unread = routes
      .filter((route) => route.unreadable.length > 0)
      .map(
        (route) => `${relative(process.cwd(), route.fileName)} : ${route.unreadable.join(", ")}`,
      );
    expect(unread).toEqual([]);
  });

  it("chaque méthode appelle le limiteur, relève d'une règle de structure ou d'une exception justifiée", () => {
    expect(unlimitedHandlers(handlers, EXEMPTIONS)).toEqual([]);
  });

  it("chaque exception désigne une méthode existante, sans limite, et porte une raison", () => {
    expect(staleExemptions(handlers, EXEMPTIONS)).toEqual([]);
  });

  it("une limite tenue par un module est appelée par la fonction de ce module que la route utilise", () => {
    expect(brokenLimitedIn(handlers, EXEMPTIONS, readRepositoryModule)).toEqual([]);
  });
});

describe("lecture des routes (sources en mémoire)", () => {
  const IMPORTS = [
    'import { apiRoute } from "@/lib/api-route";',
    'import { costly } from "@/lib/costly";',
  ].join("\n");
  const LIMIT = 'import { enforceUserRateLimit } from "@/lib/rate-limit";';
  const CALL =
    'await enforceUserRateLimit({ userId: "u", bucketKey: "b", limit: 1, windowSeconds: 1 });';
  const read = (text: string, fileName = "route.ts", route = "zz") =>
    readRoute(route, { fileName, text });
  const unlimited = (text: string, fileName?: string) =>
    unlimitedHandlers(read(text, fileName).handlers, {});

  it("compte un appel direct, et un import renommé", () => {
    expect(
      unlimited(
        `${IMPORTS}\n${LIMIT}\nexport const GET = apiRoute({}, async (r) => { ${CALL} return costly(r); });`,
      ),
    ).toEqual([]);
    expect(
      unlimited(
        `${IMPORTS}\nimport { enforceUserRateLimit as throttle } from "@/lib/rate-limit";\n` +
          "export const GET = apiRoute({}, async (r) => { await throttle({}); return costly(r); });",
      ),
    ).toEqual([]);
  });

  it("ne compte ni une chaîne, ni un commentaire, ni le texte qui suit une expression régulière", () => {
    expect(
      unlimited(
        `${IMPORTS}\n${LIMIT}\nexport const GET = apiRoute({ fallbackMessage: "enforceUserRateLimit(" }, async (r) => costly(r));`,
      ),
    ).toEqual(["zz GET"]);
    expect(
      unlimited(
        `${IMPORTS}\n${LIMIT}\n// ${CALL}\nexport const GET = apiRoute({}, async (r) => costly(r)); /* ${CALL} */`,
      ),
    ).toEqual(["zz GET"]);
    expect(
      unlimited(
        `${IMPORTS}\nconst QUOTE = /"/;\nexport const GET = apiRoute({}, async (r) => costly(r, QUOTE)); // enforceUserRateLimit(`,
      ),
    ).toEqual(["zz GET"]);
    // Le fichier reste lisible après l'expression régulière : un appel réel y est vu.
    expect(
      unlimited(
        `${IMPORTS}\n${LIMIT}\nconst QUOTE = /"/;\nexport const GET = apiRoute({}, async (r) => { ${CALL} return costly(r, QUOTE); });`,
      ),
    ).toEqual([]);
  });

  it("ne compte qu'un limiteur importé de @/lib/rate-limit", () => {
    expect(
      unlimited(
        `${IMPORTS}\nconst enforceIpRateLimit = async (_: unknown) => undefined;\n` +
          "export const GET = apiRoute({}, async (r) => { await enforceIpRateLimit({}); return costly(r); });",
      ),
    ).toEqual(["zz GET"]);
    expect(
      unlimited(
        `${IMPORTS}\nimport { enforceUserRateLimit } from "@/lib/other";\n` +
          `export const GET = apiRoute({}, async (r) => { ${CALL} return costly(r); });`,
      ),
    ).toEqual(["zz GET"]);
  });

  it("suit les fonctions locales appelées, sans confondre un homonyme ni lire le premier niveau", () => {
    const source = [
      IMPORTS,
      LIMIT,
      `async function limit() { ${CALL} }`,
      "export const POST = apiRoute({}, async (r) => { await limit(); return costly(r); });",
      "export const GET = apiRoute({}, async (r) => costly({ request: r, limit: 50 }));",
    ].join("\n");
    expect(unlimited(source)).toEqual(["zz GET"]);
    expect(
      unlimited(
        `${IMPORTS}\n${LIMIT}\nexport const GET = apiRoute({}, async (r) => costly(r));\n` +
          `if (process.env.JAMAIS) void enforceUserRateLimit({});`,
      ),
    ).toEqual(["zz GET"]);
    // Gestionnaire passé par une constante locale (`export const GET = retired`).
    expect(
      unlimited(
        `${IMPORTS}\n${LIMIT}\nconst handler = apiRoute({}, async (r) => { ${CALL} return costly(r); });\nexport const GET = handler;`,
      ),
    ).toEqual([]);
  });

  it("refuse les formes d'export qu'il ne sait pas lire", () => {
    const forms = [
      `${IMPORTS}\nconst handlers = { GET: apiRoute({}, async (r) => costly(r)) };\nexport const { GET } = handlers;`,
      `${IMPORTS}\nconst handler = apiRoute({}, async (r) => costly(r));\nexport { handler as GET };`,
      'export { GET } from "../autre/route";',
      'export * from "../autre/route";',
    ];
    for (const form of forms) expect(read(form).unreadable, form).not.toEqual([]);
  });

  it("lit les fichiers de route de toute extension", () => {
    for (const name of [
      "route.ts",
      "route.tsx",
      "route.js",
      "route.jsx",
      "route.mjs",
      "route.cjs",
    ]) {
      expect(ROUTE_FILE.test(name), name).toBe(true);
    }
    expect(ROUTE_FILE.test("route.test.ts")).toBe(false);
    const jsx = `${IMPORTS}\nexport const GET = apiRoute({}, async () => <p />);`;
    expect(unlimited(jsx, "route.jsx")).toEqual(["zz GET"]);
    expect(
      unlimited(`${IMPORTS}\nexport async function GET(r) { return costly(r); }`, "route.cjs"),
    ).toEqual(["zz GET"]);
  });

  it("n'applique une règle de structure qu'à la forme attendue", () => {
    const admin = (imports: string, options: string) =>
      readRoute("admin/x", {
        fileName: "route.ts",
        text: `${imports}\nexport const GET = adminRoute(${options}, async () => ({}));`,
      }).handlers[0].structural;
    const right = 'import { adminRoute } from "@/lib/admin-route-deadline";';
    expect(admin(right, '{ scope: "x", guard: "admin" }')).toBeDefined();
    expect(admin(right, '{ scope: "x" }')).toBeUndefined();
    expect(
      admin('import { adminRoute } from "@/lib/autre";', '{ guard: "admin" }'),
    ).toBeUndefined();
    expect(
      readRoute("autre/x", {
        fileName: "route.ts",
        text: `${right}\nexport const GET = adminRoute({ guard: "admin" }, async () => ({}));`,
      }).handlers[0].structural,
    ).toBeUndefined();
  });

  it("pour limitedIn, suit la fonction importée que la méthode appelle", () => {
    const modules: Record<string, string> = {
      "@/lib/exports": [
        'import { enforceUserRateLimit } from "@/lib/rate-limit";',
        "async function guard() { await enforceUserRateLimit({}); }",
        "export async function limitedExport() { await guard(); }",
        "export async function freeExport() {}",
      ].join("\n"),
    };
    const reader: ModuleReader = (specifier) =>
      modules[specifier] === undefined
        ? undefined
        : { fileName: "module.ts", text: modules[specifier] };
    const exemption = { "zz GET": { why: "test", limitedIn: "@/lib/exports" } };
    const route = (fn: string) =>
      read(
        `import { limitedExport, freeExport } from "@/lib/exports";\nexport async function GET() { return ${fn}(); }`,
      ).handlers;
    expect(brokenLimitedIn(route("limitedExport"), exemption, reader)).toEqual([]);
    expect(brokenLimitedIn(route("freeExport"), exemption, reader)).toEqual(["zz GET"]);
    expect(brokenLimitedIn(route("String"), exemption, reader)).toEqual(["zz GET"]);
  });
});
