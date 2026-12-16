import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Glossaire Immojudis : un seul terme par notion dans les textes visibles.
 *  - « enchère plafond » (jamais « prix plafond », « mise plafond », « plafond d'enchère »,
 *    « enchère maximale », « mise maximale ») ;
 *  - « offre plafond » pour une vente par offres (vente notariale interactive) : jamais « offre
 *    maximale », « offre maximum », « plafond d'offre », ni « prix maximal » pour ce montant ;
 *  - « offre Analyse » (jamais « Premium ») ;
 *  - « favoris » (jamais « Mes ventes suivies ») ;
 *  - « Immojudis » (jamais « ImmoJudis »).
 * Et des mots écartés partout dans `src/` (voir plus bas) : « décote », « bonne affaire »,
 * « vous pouvez enchérir ».
 */
const ROOT = process.cwd();

// Fichiers dont le texte est figé ou relève d'un autre périmètre (pages légales dont
// l'empreinte est verrouillée, routes API, facturation, e-mails d'alerte).
const EXEMPT = [
  /^src\/app\/api\//,
  /^src\/routes\/legal\.tsx$/,
  /^src\/lib\/legal-documents/,
  /^src\/lib\/billing/,
  /^src\/lib\/email-alerts/,
  /^src\/lib\/alert-/,
  /^src\/lib\/plans/,
  /^src\/lib\/profitability/,
  /^src\/integrations\//,
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const sources = [...files(join(ROOT, "src")), ...files(join(ROOT, "emails"))]
  .map((path) => ({ path: relative(ROOT, path), text: readFileSync(path, "utf8") }))
  .filter(({ path }) => !EXEMPT.some((pattern) => pattern.test(path)));

function offenders(pattern: RegExp): string[] {
  return sources.filter(({ text }) => pattern.test(text)).map(({ path }) => path);
}

const CEILING_BID_SYNONYMS =
  /prix plafond|mise plafond|plafond d['’]enchère|enchère maximale|mise maximale|Mise plafond/i;

/** Fichiers qui gardent un autre terme que « enchère plafond », chacun pour sa raison. */
const CEILING_BID_EXEMPT: Record<string, string> = {
  "src/lib/property-report/saved-wording.ts":
    "reconnaît l'ancienne phrase « mise maximale » des rapports enregistrés",
};

describe("vocabulaire uniforme", () => {
  it("n'emploie plus « Premium » dans les textes visibles", () => {
    expect(offenders(/(?<![A-Za-z_.])Premium(?![A-Za-z])/)).toEqual([]);
  });

  it("écrit toujours Immojudis", () => {
    expect(offenders(/ImmoJudis/)).toEqual([]);
  });

  it("n'emploie qu'un terme pour l'enchère plafond", () => {
    expect(
      offenders(CEILING_BID_SYNONYMS).filter((path) => !Object.hasOwn(CEILING_BID_EXEMPT, path)),
    ).toEqual([]);
  });

  it("ne garde aucune exemption de l'enchère plafond devenue inutile", () => {
    const found = offenders(CEILING_BID_SYNONYMS);
    expect(Object.keys(CEILING_BID_EXEMPT).filter((path) => !found.includes(path))).toEqual([]);
  });

  it("n'emploie qu'un terme pour l'offre plafond", () => {
    expect(
      offenders(
        /offre maximale|offre maximum|offre limite|plafond d['’]offre|prix maximal (?:à ne pas dépasser|de votre offre)/i,
      ),
    ).toEqual([]);
  });

  it("dit « offre Analyse » et non « plan Analyse »", () => {
    expect(offenders(/plan Analyse/)).toEqual([]);
  });

  it("dit « faire une offre allant jusqu'à », jamais « offrir jusqu'à »", () => {
    expect(offenders(/offrir jusqu/)).toEqual([]);
  });

  it("dit « favoris » et non « ventes suivies »", () => {
    expect(offenders(/Mes ventes suivies/)).toEqual([]);
  });
});

/**
 * Mots écartés : « décote » (on dit « écart avec le marché »), « bonne affaire », « vous pouvez
 * enchérir » (on dit « votre enchère plafond est de »). Cherchés dans tout `src/` hors tests et hors
 * commentaires, sans les exemptions générales de ce fichier.
 */
const BANNED_WORDING = /d[ée]cote|bonnes? affaires?|vous pouvez ench[ée]rir/i;

/** Fichiers qui gardent un de ces mots, chacun pour sa raison. */
const BANNED_WORDING_EXEMPT: Record<string, string> = {
  "src/lib/listing-gaps.server.ts":
    "consigne au modèle : la liste des mots qu'il ne doit pas écrire",
  "src/app/methode-ecart-marche/page.tsx": "cite le libellé « Décote de départ », venu des données",
  "src/lib/alerts.ts": "raison de non-correspondance d'une alerte, jamais affichée",
  "src/lib/alert-reasons.ts": "reconnaît l'ancien nom de la raison des notifications enregistrées",
  "src/lib/property-report/saved-wording.ts":
    "reconnaît les anciennes phrases et l'ancien libellé du contrôle d'écart des rapports enregistrés",
  "src/lib/data-quality-monitor.ts": "texte de l'administration",
};

/** Le code sans ses commentaires, imprimé par TypeScript : chaînes et texte JSX restent. */
function withoutComments(path: string, text: string): string {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  return ts.createPrinter({ removeComments: true }).printFile(file);
}

describe("mots écartés", () => {
  const offenders = files(join(ROOT, "src"))
    .map((path) => ({ path: relative(ROOT, path), text: readFileSync(path, "utf8") }))
    // Filtre grossier d'abord : seuls les fichiers qui contiennent le mot sont analysés.
    .filter(({ text }) => BANNED_WORDING.test(text))
    .filter(({ path, text }) => BANNED_WORDING.test(withoutComments(path, text)))
    .map(({ path }) => path);

  it("n'écrit ni « décote », ni « bonne affaire », ni « vous pouvez enchérir » hors commentaires", () => {
    expect(offenders.filter((path) => !Object.hasOwn(BANNED_WORDING_EXEMPT, path))).toEqual([]);
  });

  it("ne garde aucune exemption devenue inutile", () => {
    expect(Object.keys(BANNED_WORDING_EXEMPT).filter((path) => !offenders.includes(path))).toEqual(
      [],
    );
  });
});
