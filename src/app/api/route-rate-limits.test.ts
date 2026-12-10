import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Aucune route sans limite de débit (audit du 07/12/2026, n° 23) : chaque méthode HTTP de chaque
 * fichier `src/app/api/**\/route.ts` appelle le limiteur partagé (`@/lib/rate-limit`), ou relève d'une
 * règle de structure (administration, cron), ou figure dans `EXEMPTIONS` avec sa raison. Une route
 * ajoutée sans limite fait échouer ce test : il faut alors la limiter, ou l'inscrire ici en disant
 * pourquoi elle n'en a pas besoin.
 *
 * Lecture statique du code : un appel au limiteur, direct ou par une fonction locale du fichier,
 * compte ; un commentaire qui le cite ne compte pas.
 */

const API_ROOT = join(process.cwd(), "src/app/api");
const ROUTE_FILE = /^route\.(?:ts|tsx|js|mjs)$/;
const METHODS = "GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS";
const LIMITER_CALL =
  /\b(?:enforceUserRateLimit|enforceIpRateLimit|enforceGlobalRateLimit|enforceDailyOperationLimits|tryConsumeUserRateLimit)\(/;

type Exemption = {
  why: string;
  /** Module (`@/lib/…`) qui applique la limite pour la route : il doit être importé et l'appeler. */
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
  "property-reports/[id] PATCH": { why: OWN_ROWS },
  "property-reports/[id] DELETE": { why: OWN_ROWS },
  "property-reports/[id]/share POST": { why: OWN_ROWS },
  "property-reports/[id]/share DELETE": { why: OWN_ROWS },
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

/**
 * Règles de structure : une famille entière de routes, reconnue à sa forme, n'a pas de limite par
 * compte. Une route du dossier qui n'a pas cette forme n'en profite pas.
 */
const STRUCTURAL_RULES: Array<{ why: string; applies: (route: string, code: string) => boolean }> =
  [
    {
      why: "Administration : `adminRoute` exige le rôle administrateur avant le gestionnaire ; seuls quelques comptes de confiance y accèdent.",
      applies: (route, code) =>
        route.startsWith("admin/") && /\badminRoute\b/.test(code) && /guard:\s*"admin"/.test(code),
    },
    {
      why: "Cron : `runMonitoredCron` exige le secret de la plateforme ; seul l'ordonnanceur appelle.",
      applies: (route, code) => route.startsWith("cron/") && /\brunMonitoredCron\(/.test(code),
    },
  ];

/** Retire les commentaires `//` et `/* *\/` hors des chaînes (guillemets simples, doubles, gabarits). */
function stripComments(text: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      out += char;
      if (char === "\\") {
        out += text[i + 1] ?? "";
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
    } else if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      i = (end < 0 ? text.length : end) - 1;
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else {
      if (char === '"' || char === "'" || char === "`") quote = char;
      out += char;
    }
  }
  return out;
}

/** Les instructions de premier niveau d'un fichier : chacune commence en colonne 0. */
function topLevelStatements(code: string): string[] {
  const starts = [
    ...code.matchAll(/^(?:export\s|async\s|function\s|const\s|let\s|var\s|class\s)/gm),
  ].map((match) => match.index);
  return starts.map((start, index) => code.slice(start, starts[index + 1] ?? code.length));
}

/** Fonctions et constantes locales qui appellent le limiteur, directement ou l'une par l'autre. */
function limitingHelpers(statements: string[]): Set<string> {
  const declared = statements.flatMap((statement) => {
    const name = /^(?:async\s+)?function\s+(\w+)|^(?:const|let|var)\s+(\w+)\s*=/.exec(statement);
    return name ? [{ name: name[1] ?? name[2], statement }] : [];
  });
  const helpers = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const { name, statement } of declared) {
      if (helpers.has(name)) continue;
      if (LIMITER_CALL.test(statement) || [...helpers].some((h) => usesName(statement, h))) {
        helpers.add(name);
        grew = true;
      }
    }
  }
  return helpers;
}

function usesName(statement: string, name: string): boolean {
  return new RegExp(`\\b${name}\\b`).test(statement);
}

type Handler = { route: string; method: string; file: string; code: string; limited: boolean };

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(path);
    return ROUTE_FILE.test(entry.name) ? [path] : [];
  });
}

function routeName(file: string): string {
  return relative(API_ROOT, file).split(sep).slice(0, -1).join("/");
}

/** Une méthode exportée sous une autre forme (`export { x as GET }`, `export *`) n'est pas lue. */
function unreadableExports(code: string): boolean {
  return (
    /^export\s*\*/m.test(code) ||
    [...code.matchAll(/^export\s*\{([^}]*)\}/gm)].some((match) =>
      new RegExp(`\\b(?:${METHODS})\\b`).test(match[1]),
    )
  );
}

function readHandlers(file: string): Handler[] {
  const code = stripComments(readFileSync(file, "utf8"));
  const statements = topLevelStatements(code);
  const helpers = limitingHelpers(statements);
  const exported = new RegExp(
    `^export\\s+(?:(?:const|let|var)\\s+(${METHODS})\\b|(?:async\\s+)?function\\s+(${METHODS})\\b)`,
  );
  return statements.flatMap((statement) => {
    const match = exported.exec(statement);
    if (!match) return [];
    const limited =
      LIMITER_CALL.test(statement) || [...helpers].some((name) => usesName(statement, name));
    return [
      {
        route: routeName(file),
        method: match[1] ?? match[2],
        file,
        code: statement,
        limited,
      },
    ];
  });
}

const files = routeFiles(API_ROOT);
const handlers = files.flatMap(readHandlers);
const key = (handler: Pick<Handler, "route" | "method">) => `${handler.route} ${handler.method}`;
const structurallyExempt = (handler: Handler) =>
  STRUCTURAL_RULES.some((rule) => rule.applies(handler.route, handler.code));

function moduleFile(specifier: string): string | undefined {
  const base = join(process.cwd(), "src", specifier.replace(/^@\//, ""));
  return [".ts", ".tsx", "/index.ts"]
    .map((suffix) => base + suffix)
    .find((path) => existsSync(path));
}

describe("aucune route /api sans limite de débit", () => {
  it("lit toutes les routes : chaque fichier exporte au moins une méthode sous une forme reconnue", () => {
    expect(handlers.length).toBeGreaterThan(150);
    const unread = files
      .filter((file) => {
        const code = stripComments(readFileSync(file, "utf8"));
        return unreadableExports(code) || readHandlers(file).length === 0;
      })
      .map((file) => relative(process.cwd(), file));
    expect(unread).toEqual([]);
  });

  it("chaque méthode appelle le limiteur, relève d'une règle de structure ou d'une exception justifiée", () => {
    const unlimited = handlers
      .filter((handler) => !handler.limited && !structurallyExempt(handler))
      .filter((handler) => !EXEMPTIONS[key(handler)])
      .map(key);
    expect(unlimited).toEqual([]);
  });

  it("chaque exception désigne une méthode existante, sans limite, et porte une raison", () => {
    const byKey = new Map(handlers.map((handler) => [key(handler), handler]));
    const stale = Object.entries(EXEMPTIONS)
      .filter(([name, exemption]) => {
        const handler = byKey.get(name);
        return !handler || handler.limited || structurallyExempt(handler) || !exemption.why.trim();
      })
      .map(([name]) => name);
    expect(stale).toEqual([]);
  });

  it("une limite tenue par un module est bien appelée par ce module, que la route importe", () => {
    const broken = Object.entries(EXEMPTIONS)
      .filter(([, exemption]) => exemption.limitedIn)
      .filter(([name, exemption]) => {
        const handler = handlers.find((candidate) => key(candidate) === name);
        const source = moduleFile(exemption.limitedIn!);
        const imported = handler
          ? readFileSync(handler.file, "utf8").includes(`from "${exemption.limitedIn}"`)
          : false;
        return (
          !imported || !source || !LIMITER_CALL.test(stripComments(readFileSync(source, "utf8")))
        );
      })
      .map(([name]) => name);
    expect(broken).toEqual([]);
  });
});
