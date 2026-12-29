import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { observatoryResults, secondCalculation } from "./observatory-results.server";
import { inlineText, observatoryStudy, parseStudy, studySource } from "./observatory-study.server";

const PERCENT_ALREADY = /^(evolutions\.|evolution_departement\.|evolution\(|reste\()/;
const CONSTANTS: Record<string, number> = { "externe-1": 1, "un-centieme": 0.01 };

/** Une clé peut contenir une espace ou un point : la plus longue qui convient. */
function readPath(path: string): number {
  if (path in CONSTANTS) return CONSTANTS[path];
  let value: unknown = observatoryResults();
  for (let rest = path; rest; ) {
    if (typeof value !== "object" || value === null) throw new Error(`chemin inconnu : ${path}`);
    const key = Object.keys(value)
      .sort((a, b) => b.length - a.length)
      .find((name) => rest === name || rest.startsWith(`${name}.`));
    if (key === undefined) throw new Error(`chemin inconnu : ${path}`);
    value = (value as Record<string, unknown>)[key];
    rest = rest.slice(key.length + 1);
  }
  if (typeof value !== "number") throw new Error(`pas un nombre : ${path}`);
  return value;
}

function operands(list: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of list) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === ";" && depth === 0) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts;
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const OPERATIONS: Record<string, (values: number[]) => number> = {
  complement: ([a]) => 1 - a,
  reste: ([a]) => 100 + a,
  moyenne: (values) => sum(values) / values.length,
  somme: sum,
  part: ([a, b]) => a / b,
  evolution: ([a, b]) => 100 * (b / a - 1),
};

/** Adjudications d'un mois à un autre, bornes comprises (« 2020-04 »). */
function monthsTotal(first: string, last: string): number {
  const csv = readFileSync(
    join(process.cwd(), "src/content/observatoire/donnees/volumes_mois.csv"),
    "utf8",
  );
  const rows = csv
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.split(","));
  return sum(
    rows.flatMap(([month, count]) => (month >= first && month <= last ? [Number(count)] : [])),
  );
}

function compute(expression: string): number {
  const months = /^mois\(([\d-]+);([\d-]+)\)$/.exec(expression);
  if (months) return monthsTotal(months[1], months[2]);
  const call = /^(\w+)\((.*)\)$/.exec(expression);
  if (!call) return readPath(expression);
  const operation = OPERATIONS[call[1]];
  if (!operation) throw new Error(`calcul inconnu : ${expression}`);
  return operation(operands(call[2]).map(compute));
}

/** Arrondis voulus, plus larges que l’unité : résultat → pas. */
const ROUNDED_TO: Record<string, number> = {
  "une_vente_sur.2014": 10,
  "une_vente_sur.2023": 10,
  "projection.2024.projete": 10,
  "projection.2025.projete": 10,
  "projection.2025.ic95.0": 10,
  "projection.2025.ic95.1": 10,
};

/**
 * Chiffres du second calcul, dans l'ordre du texte : valeur affichée, ligne de `second_calcul.csv`, puis
 * colonne ou pas d'arrondi quand ce n'est pas la valeur à l'unité.
 */
const SECOND_FIGURES: ReadonlyArray<
  [shown: string, name: string, column?: "ic95_bas" | "ic95_haut", step?: number]
> = [
  ["57 %", "prix adjugé par régression"],
  ["3 100", "estimation des adjudications de 2025", undefined, 100],
  ["2 850", "estimation des adjudications de 2025", "ic95_bas", 10],
  ["3 420", "estimation des adjudications de 2025", "ic95_haut", 10],
  ["57 %", "prix adjugé par régression"],
  ["99 %", "ventes ordinaires témoins, référence à moins de 1 km"],
  ["100 %", "ventes ordinaires témoins, référence de la commune"],
  ["60 %", "rapport au prix de la commune"],
  ["55 %", "rapport au prix du département, mêmes ventes qu'à la commune"],
  ["59 %", "rapport au prix de la commune, petits marchés inclus"],
  ["57 %", "prix adjugé par régression"],
  ["27 %", "logements adjugés revendus dans les 24 mois"],
  ["3 250", "estimation des adjudications de 2024", undefined, 10],
  ["60,4 %", "rapport au prix de la commune"],
];

/** Le nombre affiché, sans son signe, arrondit-il ce résultat à sa dernière décimale, ou au pas donné ? */
function isRounding(shown: string, value: number, step?: number): boolean {
  const digits = shown.replace(/[^\d,]/g, "");
  const unit = step ?? 10 ** -(digits.split(",")[1]?.length ?? 0);
  const gap = Math.abs(Math.abs(value) - Number(digits.replace(",", ".")));
  return digits !== "" && gap <= unit / 2 + 1e-9;
}

/** Sens que le texte donne à un chiffre sans signe : « de moins » juste après, sinon le dernier mot avant. */
function writtenSense(before: string, after: string): "baisse" | "hausse" | null {
  const next = /^[*]*(?: d'\p{L}+)? de (moins|plus)/u.exec(after)?.[1];
  const previous = before.match(/recul|baisse|écart|de moins|hausse|progresse|augment|de plus/gi);
  const word = next ?? previous?.at(-1)?.toLowerCase();
  if (!word) return null;
  return /recul|baisse|écart|moins/.test(word) ? "baisse" : "hausse";
}

/**
 * Ce qui sépare un chiffre affiché de son résultat, à la précision affichée ; `null` s'ils concordent. Une
 * évolution écrite sans signe doit aller dans le sens que dit la phrase.
 */
function figureError(shown: string, path: string, sense?: string | null): string | null {
  let value: number;
  try {
    value = compute(path);
  } catch (error) {
    return `${shown} : ${(error as Error).message}`;
  }
  if (shown.includes("%") && !PERCENT_ALREADY.test(path) && !/(^|[._])pct(\W|$)/.test(path)) {
    value *= 100;
  }
  if (/^[+−]/.test(shown) && shown.startsWith("−") !== value < 0)
    return `${shown} : signe, ${path}`;
  const isChange = value < 0 || /^evolution/.test(path);
  if (sense !== undefined && isChange && !/^[+−]/.test(shown)) {
    if (sense !== (value < 0 ? "baisse" : "hausse")) return `${shown} : sens, ${path}`;
  }
  return isRounding(shown, value, ROUNDED_TO[path])
    ? null
    : `${shown} au lieu de ${value} : ${path}`;
}

// Ligne par ligne : une ligne du texte est un paragraphe, une puce ou une rangée de tableau.
const figures = studySource()
  .split("\n")
  .flatMap((line) =>
    [...line.matchAll(/\{\{([^|{}@]+)\|([^{}]+)\}\}/g)].map((match) => ({
      shown: match[1].trim(),
      path: match[2].trim(),
      sense: writtenSense(
        line.slice(0, match.index).replace(/\|[^{}]+\}\}/g, ""),
        line.slice(match.index + match[0].length),
      ),
    })),
  );

describe("texte de l'observatoire", () => {
  it("n'affiche que des chiffres égaux aux résultats", () => {
    const linked = figures.filter(({ path }) => !path.startsWith("externe:"));
    expect(linked.length).toBeGreaterThan(100);
    expect(
      linked.map(({ shown, path, sense }) => figureError(shown, path, sense)).filter(Boolean),
    ).toEqual([]);
  });

  it("n'affiche du second calcul que ses résultats, et rien d'extérieur sauf l'Insee", () => {
    const external = figures.filter(({ path }) => path.startsWith("externe:"));
    const second = external.filter(({ path }) => path === "externe:calcul-b");
    expect(second.map(({ shown }) => shown)).toEqual(SECOND_FIGURES.map(([shown]) => shown));
    for (const [shown, name, column = "valeur", step] of SECOND_FIGURES) {
      const value = secondCalculation()[name]?.[column];
      expect(value != null && isRounding(shown, value, step), `${shown} : ${name}`).toBe(true);
    }
    expect(external.filter((figure) => !second.includes(figure)).map(({ path }) => path)).toEqual([
      "externe:insee",
      "externe:insee",
    ]);
  });

  it.each([
    ["36 %", "evolutions.2014-2023.pct"],
    ["+35 %", "evolutions.2014-2023.pct"],
    ["5 248", "volumes_annee.2014.adjudications"],
    ["10", "volumes_annee.2014.absent"],
    ["30 %", "evolutions.2014-2023.pct"],
    ["3 000", "volumes_annee.2024.adjudications"],
    ["35 %", "evolutions.2014-2023.pct", "une hausse de "],
    ["35 %", "evolutions.2014-2023.pct", "", " de plus."],
  ])("refuserait « %s » pour %s", (shown, path, before = "un recul de ", after = "") => {
    expect(figureError(shown, path, writtenSense(before, after))).not.toBeNull();
  });

  it("n'a ni passage en attente, ni mot écarté", () => {
    const source = studySource();
    expect(source).not.toMatch(/en attente/i);
    expect(source).not.toMatch(
      /décote|bonne affaire|plus-value|rentabilité|garanti|recommandé|inédit|première étude|seule étude|recul continu|\(s\)/i,
    );
  });

  it("dit qui finance l'étude", () => {
    const text = JSON.stringify(observatoryStudy());
    expect(text).toContain("Étude réalisée et financée par Immojudis, qui vend un service");
  });

  it("donne une ancre différente à chaque titre", () => {
    const ids = observatoryStudy().sections.flatMap(({ id, blocks }) => [
      id,
      ...blocks.flatMap((block) => (block.kind === "subheading" ? [block.id] : [])),
    ]);
    expect(ids.filter((id, index) => !id || ids.indexOf(id) !== index)).toEqual([]);
  });
});

describe("résultats publiés", () => {
  const results = observatoryResults() as unknown as Record<string, Record<string, unknown>>;

  it("n'ont pas le rapport entre prix de revente et prix adjugé", () => {
    expect(JSON.stringify(results.reventes)).not.toMatch(/rapport_prix|prix_revente/);
  });

  it("s'arrêtent à 2024 par type de bien et par profil", () => {
    expect(results.types).not.toHaveProperty("2025");
    expect(results.profil).not.toHaveProperty("2025");
  });
});

describe("lecture du texte", () => {
  it("numérote les notes dans l'ordre de leur appel", () => {
    const { notes } = parseStudy("## A\n\nUn[^b] deux[^a] trois[^b].\n\n[^a]: Alpha\n[^b]: Bêta");
    expect(notes.map(({ id, content }) => [id, inlineText(content)])).toEqual([
      ["1", "Bêta"],
      ["2", "Alpha"],
    ]);
  });

  it("pose les apostrophes et les espaces insécables, sauf dans les adresses et le code", () => {
    const [{ blocks }] = parseStudy(
      "## A\n\nL'an « 1 » : {{5 247|a.b}} € ? `l'x : y` [d'ici](https://a.fr/l'a)",
    ).sections;
    expect(blocks).toMatchObject([
      {
        content: [
          { text: "L’an «\u00a01\u00a0»\u00a0: " },
          { kind: "figure", text: "5\u00a0247", path: "a.b" },
          { text: "\u00a0€\u00a0? " },
          { kind: "code", text: "l'x : y" },
          { text: " " },
          { kind: "link", href: "https://a.fr/l'a", children: [{ text: "d’ici" }] },
        ],
      },
    ]);
  });

  it("garde entier un chiffre dans une cellule de tableau", () => {
    const [{ blocks }] = parseStudy("## A\n\n| X | Y |\n|---|---|\n| a | {{1|b.c}} € |").sections;
    expect(blocks).toMatchObject([
      {
        kind: "table",
        rows: [[[{ text: "a" }], [{ kind: "figure", text: "1" }, { text: "\u00a0€" }]]],
      },
    ]);
  });

  it.each([
    ["un chiffre mal écrit", "## A\n\nIl y a {{5 ventes."],
    ["un titre de trop bas niveau", "## A\n\n#### B"],
    ["un emplacement inconnu", "## A\n\n[[image:x]]"],
    ["une note jamais écrite", "## A\n\nUn[^a]."],
    ["une note jamais appelée", "## A\n\nUn.\n\n[^a]: Alpha"],
    ["un gras mal fermé dans une citation", "## A\n\n> Un **deux."],
    ["un emplacement au milieu d'une cellule", "## A\n\n| X |\n|---|\n| a [[bloc:x]] |"],
    ["un lien mal écrit dans un sous-titre", "## A\n\n### B [c](d e)"],
    ["un trait de séparation", "## A\n\nUn.\n\n---"],
    ["une image", "## A\n\n![b](https://a.fr/c.png)"],
    ["un texte avant le premier titre", "Bonjour"],
  ])("refuse %s", (_, markdown) => {
    expect(() => parseStudy(markdown)).toThrow(/etude\.md/);
  });
});
