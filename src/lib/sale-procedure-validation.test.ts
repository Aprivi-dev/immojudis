import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod/mini";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import {
  parseSaleProcedure,
  type SaleProcedure,
  type SaleProcedureSource,
  type StateSaleMethod,
} from "@/lib/sale-procedure";
import { saleProcedureSchema } from "@/lib/sale-procedure-schema";

/**
 * Le navigateur lit la procédure d'une vente avec un validateur écrit à la main
 * (`parseSaleProcedure`), les tests gardent le schéma zod/mini de référence (`saleProcedureSchema`).
 * Les deux doivent accepter, refuser et rendre exactement la même chose : mêmes valeurs, mêmes clés
 * (et dans le même ordre), mêmes objets neufs ou repris de l'entrée. La comparaison passe par les
 * deux chemins de zod : compilé (`new Function`) et interprété, celui du navigateur quand la
 * politique de sécurité du site interdit `eval`.
 *
 * Les champs éprouvés viennent de la forme du schéma (`_zod.def`), pas de la procédure d'exemple :
 * un champ déclaré par le schéma seul, même facultatif et absent de l'exemple, est éprouvé ; un champ
 * que le validateur seul lirait est refusé par le contrôle des clés lues.
 */

const BASE = EXAMPLE_SALE.source_blocks.sale_procedure;
type Json = Record<string, unknown>;
type Path = (string | number)[];

// ---------------------------------------------------------------------------------------------
// Forme du schéma

/** Ce que le test lit de la définition d'un schéma zod 4 (`schema._zod.def`). */
type SchemaDef = {
  type: string;
  shape?: Record<string, SchemaNode>;
  innerType?: SchemaNode;
  out?: SchemaNode;
  element?: SchemaNode;
  entries?: Record<string, string>;
  values?: unknown[];
};
type SchemaNode = { _zod: { def: SchemaDef } };

const ROOT_SCHEMA: SchemaNode = saleProcedureSchema;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Le schéma sans ses enveloppes : facultatif, nul, valeur par défaut, prétraitement. */
function unwrap(node: SchemaNode): SchemaDef {
  const def = node._zod.def;
  if (def.type === "optional" || def.type === "nullable" || def.type === "default") {
    return unwrap(def.innerType as SchemaNode);
  }
  if (def.type === "pipe") return unwrap(def.out as SchemaNode);
  return def;
}

/** Une valeur acceptée par le schéma, avec toutes ses clés, facultatives comprises. */
function sampleOf(node: SchemaNode): unknown {
  const def = unwrap(node);
  switch (def.type) {
    case "object":
      return Object.fromEntries(
        Object.entries(def.shape ?? {}).map(([key, child]) => [key, sampleOf(child)]),
      );
    case "array":
      return [sampleOf(def.element as SchemaNode)];
    case "enum":
      return Object.values(def.entries ?? {})[0];
    case "literal":
      return def.values?.[0];
    case "string":
      return "texte";
    case "number":
      return 1;
    case "boolean":
      return true;
    case "unknown":
      return "valeur";
    default:
      // Un nouveau type dans le schéma : à ajouter ici pour qu'il soit éprouvé.
      throw new Error(`Type de schéma non prévu par le test : ${def.type}`);
  }
}

/** La valeur donnée, complétée des clés déclarées qui lui manquent (listes vides : une case). */
function complete(node: SchemaNode, value: unknown): unknown {
  if (value === undefined) return sampleOf(node);
  const def = unwrap(node);
  if (def.type === "object" && isObject(value)) {
    const output: Json = { ...value };
    for (const [key, child] of Object.entries(def.shape ?? {})) {
      output[key] = complete(child, value[key]);
    }
    return output;
  }
  if (def.type === "array" && Array.isArray(value)) {
    const element = def.element as SchemaNode;
    return value.length ? value.map((item) => complete(element, item)) : [sampleOf(element)];
  }
  return value;
}

/** Chaque clé déclarée par le schéma (et chaque case des listes), avec son schéma. */
function schemaPaths(node: SchemaNode, value: unknown, prefix: Path = []) {
  const def = unwrap(node);
  const found: { path: Path; schema: SchemaNode }[] = [];
  if (def.type === "object" && isObject(value)) {
    for (const [key, child] of Object.entries(def.shape ?? {})) {
      found.push({ path: [...prefix, key], schema: child });
      found.push(...schemaPaths(child, value[key], [...prefix, key]));
    }
  }
  if (def.type === "array" && Array.isArray(value)) {
    value.forEach((item, index) => {
      found.push({ path: [...prefix, index], schema: def.element as SchemaNode });
      found.push(...schemaPaths(def.element as SchemaNode, item, [...prefix, index]));
    });
  }
  return found;
}

/** Clés déclarées par chaque objet du schéma, par niveau (`rules.guarantee`, sans les cases). */
function declaredKeys(node: SchemaNode, level = "", into = new Map<string, string[]>()) {
  const def = unwrap(node);
  if (def.type === "object") {
    into.set(level, Object.keys(def.shape ?? {}).sort());
    for (const [key, child] of Object.entries(def.shape ?? {})) {
      declaredKeys(child, level ? `${level}.${key}` : key, into);
    }
  }
  if (def.type === "array") declaredKeys(def.element as SchemaNode, level, into);
  return into;
}

/** Valeurs admises par une énumération ou un littéral : la branche acceptée est éprouvée. */
function allowedValues(node: SchemaNode): unknown[] {
  const def = unwrap(node);
  if (def.type === "enum") return Object.values(def.entries ?? {});
  if (def.type === "literal") return def.values ?? [];
  return [];
}

/** La procédure d'exemple, complétée de tous les champs déclarés que l'exemple n'a pas. */
const COMPLETE = complete(ROOT_SCHEMA, structuredClone(BASE)) as Json;
const COMPLETE_PATHS = schemaPaths(ROOT_SCHEMA, COMPLETE);

// ---------------------------------------------------------------------------------------------
// Comparaison

function zodRead(input: unknown, jitless: boolean): unknown {
  const parsed = saleProcedureSchema.safeParse(input, { jitless });
  return parsed.success ? parsed.data : null;
}

/** Forme du résultat : ordre des clés, et nœuds repris tels quels de l'entrée. */
function shape(output: unknown, input: unknown): unknown {
  if (typeof output !== "object" || output === null) return output;
  const sameAsInput = output === input;
  const from = (key: string | number) =>
    typeof input === "object" && input !== null ? (input as Json)[key as string] : undefined;
  if (Array.isArray(output)) {
    return { sameAsInput, items: output.map((item, index) => shape(item, from(index))) };
  }
  return {
    sameAsInput,
    keys: Object.keys(output),
    entries: Object.keys(output).map((key) => [key, shape((output as Json)[key], from(key))]),
  };
}

function expectSameReading(input: unknown, label = "") {
  const actual = parseSaleProcedure(input);
  for (const jitless of [false, true]) {
    const expected = zodRead(input, jitless);
    expect(actual === null, `${label} accepté ? (jitless=${jitless})`).toBe(expected === null);
    expect(actual, label).toStrictEqual(expected);
    expect(shape(actual, input), label).toStrictEqual(shape(expected, input));
  }
  return actual;
}

const clone = (): Json => structuredClone(BASE) as Json;
const cloneComplete = (): Json => structuredClone(COMPLETE);

function parentOf(root: Json, path: Path): Json {
  return path.slice(0, -1).reduce<Json>((node, key) => node[key as string] as Json, root);
}

const ODD_VALUES: unknown[] = [
  undefined,
  null,
  "",
  "texte",
  "unknown",
  "tribunal",
  "verified",
  "adjudication",
  "sale_procedure_v1",
  0,
  -0,
  -1,
  1,
  1.5,
  60,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  Number.MAX_SAFE_INTEGER,
  2 ** 53,
  true,
  false,
  [],
  ["texte"],
  [1],
  {},
  { key: "competent_court", status: "verified" },
  new Date(0),
];

/** Générateur pseudo-aléatoire à graine fixe : les mêmes cas à chaque exécution. */
function seeded(seed: number) {
  let state = seed;
  const next = () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  return { next, pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] };
}

/** Libellé d'une valeur dans le message d'échec, quelle qu'elle soit (sans prototype, `bigint`…). */
function describeValue(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

const EXOTIC_VALUES: (() => unknown)[] = [
  ...ODD_VALUES.map((value) => () => structuredClone(value)),
  () => " ",
  () => -1e-9,
  () => 1e-9,
  () => 1.0000001,
  () => -(2 ** 53),
  () => Number.MIN_VALUE,
  () => Number.MAX_VALUE,
  () => new String("texte"),
  () => new Number(1),
  () => new Boolean(true),
  () => 10n,
  () => Symbol("valeur"),
  () => ["a", undefined],
  // eslint-disable-next-line no-sparse-arrays
  () => [, "a"],
  () => Object.create(null),
  () => Object.create({ key: "hérité", status: "pending" }),
  () => new Map(),
  () => /re/,
  () => ({ key: "k", status: "verified", evidence: undefined }),
  () => ({ kind: "a", url: undefined }),
  () => Object.assign([], { kind: "x" }),
  () => function valeur() {},
  () => ({ length: 0 }),
];

// ---------------------------------------------------------------------------------------------

describe("procédure de vente : validateur du navigateur et schéma zod", () => {
  it("lisent de même la procédure d'exemple", () => {
    expect(expectSameReading(BASE)).not.toBeNull();
  });

  it("lisent de même la procédure complétée de tous les champs déclarés, facultatifs compris", () => {
    expect(expectSameReading(COMPLETE)).not.toBeNull();
    // Chaque objet du schéma est atteint, y compris les listes vides de l'exemple.
    const reached = new Set(
      COMPLETE_PATHS.map(({ path }) => path.filter((key) => typeof key === "string").join(".")),
    );
    for (const [level, keys] of declaredKeys(ROOT_SCHEMA)) {
      for (const key of keys) expect(reached, level).toContain(level ? `${level}.${key}` : key);
    }
  });

  it("lisent de même les jeux de données de zod-mini-client-schemas.test.ts", () => {
    const withExtras = {
      ...BASE,
      state_sale_method: null,
      extra_top: "gardée",
      rules: {
        ...BASE.rules,
        extra_rule: 1,
        guarantee: { ...BASE.rules.guarantee, extra_guarantee: true },
      },
      verification: {
        ...BASE.verification,
        facts: [{ key: "competent_court", status: "verified", extra_fact: "x" }],
      },
    };
    const parsed = expectSameReading(withExtras);
    expect(parsed?.state_sale_method).toBe("unknown");
    expect(parsed?.verification.facts[0]).toEqual({
      key: "competent_court",
      status: "verified",
      evidence: [],
      extra_fact: "x",
    });
    for (const days of [60, null, 0, 1.5]) {
      expectSameReading({ ...BASE, rules: { ...BASE.rules, payment_deadline_days: days } });
    }
  });

  it("refusent de même ce qui n'est pas un objet de procédure", () => {
    for (const input of [undefined, null, "procédure", 1, true, [], [BASE], new Date(0), {}]) {
      expect(expectSameReading(input)).toBeNull();
    }
  });

  it("lisent de même chaque champ déclaré par le schéma, absent, de mauvais type ou de valeur inconnue", () => {
    let accepted = 0;
    let refused = 0;
    for (const { path, schema } of COMPLETE_PATHS) {
      const key = path[path.length - 1];
      const removed = cloneComplete();
      const parent = parentOf(removed, path);
      if (Array.isArray(parent)) parent.splice(key as number, 1);
      else delete parent[key as string];
      if (expectSameReading(removed, `sans ${path.join(".")}`)) accepted += 1;
      else refused += 1;

      for (const value of [...ODD_VALUES, ...allowedValues(schema)]) {
        const changed = cloneComplete();
        parentOf(changed, path)[key as string] = value;
        if (expectSameReading(changed, `${path.join(".")} = ${describeValue(value)}`))
          accepted += 1;
        else refused += 1;
      }
    }
    // Les deux issues sont bien exercées : des champs facultatifs acceptent, les autres refusent.
    expect(accepted).toBeGreaterThan(200);
    expect(refused).toBeGreaterThan(1000);
  });

  it("le validateur ne lit, à chaque niveau, que les clés que le schéma déclare", () => {
    // Entrée qui n'a que les clés déclarées ; chaque objet note les clés qu'on lui demande.
    const reads = new Map<string, Set<string>>();
    const spied = (value: unknown, level: string): unknown => {
      if (Array.isArray(value)) return value.map((item) => spied(item, level));
      if (!isObject(value)) return value;
      const target = Object.fromEntries(
        Object.entries(value).map(([key, child]) => [
          key,
          spied(child, level ? `${level}.${key}` : key),
        ]),
      );
      const seen = reads.get(level) ?? new Set<string>();
      reads.set(level, seen);
      const note = (key: string | symbol) => {
        if (typeof key === "string") seen.add(key);
      };
      return new Proxy(target, {
        has: (object, key) => (note(key), Reflect.has(object, key)),
        get: (object, key, receiver) => (note(key), Reflect.get(object, key, receiver)),
      });
    };
    expect(parseSaleProcedure(spied(sampleOf(ROOT_SCHEMA), ""))).not.toBeNull();
    const declared = declaredKeys(ROOT_SCHEMA);
    expect([...reads.keys()].sort()).toEqual([...declared.keys()].sort());
    for (const [level, keys] of declared) {
      expect([...(reads.get(level) ?? [])].sort(), level || "racine").toEqual(keys);
    }
  });

  it("gardent de même les champs en trop, à chaque niveau, sans `__proto__`", () => {
    const objectPaths = [
      [] as Path,
      ...COMPLETE_PATHS.filter(({ schema }) => unwrap(schema).type === "object").map(
        ({ path }) => path,
      ),
    ];
    expect(objectPaths.length).toBeGreaterThan(4);
    for (const path of objectPaths) {
      for (const extra of [{ nested: 1 }, undefined, null, "texte"]) {
        const input = cloneComplete();
        const node = path.reduce<Json>((value, key) => value[key as string] as Json, input);
        node.extra = extra;
        expect(expectSameReading(input, path.join("."))).not.toBeNull();
      }
    }
    // Clé `__proto__` propre (venue d'un JSON) : ni recopiée, ni prototype changé.
    const fromJson = JSON.parse(
      JSON.stringify(BASE).replace(
        '{"schema_version"',
        '{"__proto__":{"polluted":true},"schema_version"',
      ),
    ) as Json;
    expect(Object.prototype.hasOwnProperty.call(fromJson, "__proto__")).toBe(true);
    const parsed = expectSameReading(fromJson) as Json;
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(parsed.polluted).toBeUndefined();
    // Propriété héritée énumérable : recopiée par les deux (`for…in`).
    const inherited = Object.assign(Object.create({ inherited: "oui" }) as Json, clone());
    expect((expectSameReading(inherited) as Json).inherited).toBe("oui");
  });

  it("lisent de même une clé déclarée héritée du prototype", () => {
    // Obligatoire : `verification` n'est que sur le prototype.
    const { verification, ...ownKeys } = clone();
    const fromPrototype = Object.assign(Object.create({ verification }) as Json, ownKeys);
    expect(Object.prototype.hasOwnProperty.call(fromPrototype, "verification")).toBe(false);
    expect(expectSameReading(fromPrototype, "verification héritée")).not.toBeNull();
    // Valeur par défaut (`state_sale_method`) et clé facultative (`url` d'une pièce) héritées.
    const { state_sale_method: _method, ...withoutMethod } = cloneComplete();
    expectSameReading(
      Object.assign(Object.create({ state_sale_method: "cession_amiable" }) as Json, withoutMethod),
      "state_sale_method hérité",
    );
    for (const url of ["https://exemple.test/piece", 1]) {
      const input = cloneComplete();
      const sources = (input.verification as Json).case_sources as Json[];
      const { url: _url, ...source } = sources[0];
      sources[0] = Object.assign(Object.create({ url }) as Json, source);
      expectSameReading(input, `url héritée = ${String(url)}`);
    }
  });

  it("lisent de même les objets d'origine inhabituelle", () => {
    expectSameReading(
      Object.assign(Object.create(null) as Json, cloneComplete()),
      "sans prototype",
    );
    expectSameReading(Object.create(cloneComplete()), "tout hérité");
    const nonEnumerable = Object.assign(Object.create({ hidden: 1 }) as Json, cloneComplete());
    Object.defineProperty(nonEnumerable, "x", { value: 1, enumerable: false });
    expectSameReading(nonEnumerable, "clé non énumérable");
    const withSymbol = cloneComplete();
    (withSymbol as Record<string | symbol, unknown>)[Symbol("clé")] = 1;
    expectSameReading(withSymbol, "clé symbole");
    const nested = cloneComplete();
    Object.defineProperty(nested.rules, "__proto__", {
      value: { polluted: 1 },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const parsed = expectSameReading(nested, "__proto__ propre dans rules") as Json;
    expect(Object.getPrototypeOf(parsed.rules)).toBe(Object.prototype);
    class Procedure {
      constructor() {
        Object.assign(this, cloneComplete());
      }
    }
    expectSameReading(new Procedure(), "instance de classe");
    expectSameReading(new Proxy(cloneComplete(), {}), "proxy");
  });

  it("lisent de même des combinaisons de changements tirées au hasard (graine fixe)", () => {
    const random = seeded(12345);
    const declaredNames = [...new Set([...declaredKeys(ROOT_SCHEMA).values()].flat())];
    const strayKeys = ["extra", "__proto__", "constructor", "toString", ...declaredNames];
    let accepted = 0;
    for (let round = 0; round < 3000; round += 1) {
      const input = cloneComplete();
      const changes: string[] = [];
      const count = 1 + Math.floor(random.next() * 3);
      for (let index = 0; index < count; index += 1) {
        const { path: declaredPath } = random.pick(COMPLETE_PATHS);
        // Une fois sur six, une clé déclarée ailleurs ou inconnue, posée à côté d'un champ déclaré.
        const path =
          random.next() < 1 / 6
            ? [...declaredPath.slice(0, -1), random.pick(strayKeys)]
            : declaredPath;
        let parent: unknown = input;
        for (const key of path.slice(0, -1)) {
          parent = isObject(parent) || Array.isArray(parent) ? parent[key as never] : undefined;
        }
        if (typeof parent !== "object" || parent === null) continue;
        const key = String(path[path.length - 1]);
        if (random.next() < 0.2) {
          delete (parent as Json)[key];
          changes.push(`sans ${path.join(".")}`);
        } else {
          const value = random.pick(EXOTIC_VALUES)();
          // `defineProperty` : `__proto__` devient une clé propre, comme dans un JSON lu.
          Object.defineProperty(parent, key, {
            value,
            enumerable: true,
            writable: true,
            configurable: true,
          });
          changes.push(`${path.join(".")} = ${describeValue(value)}`);
        }
      }
      if (expectSameReading(input, changes.join(" | "))) accepted += 1;
    }
    expect(accepted).toBeGreaterThan(300);
  });

  it("lisent de même les clés facultatives absentes, indéfinies ou nulles", () => {
    const source = { kind: "case", label: "Annonce" };
    const variants: Array<(input: Json) => void> = [
      (input) => delete input.state_sale_method,
      (input) => (input.state_sale_method = undefined),
      (input) => (input.state_sale_method = "cession_amiable"),
      (input) => (input.state_sale_method = "vente"),
    ];
    for (const fact of [
      { key: "k", status: "pending" },
      { key: "k", status: "pending", evidence: undefined },
      { key: "k", status: "pending", evidence: null },
      { key: "k", status: "pending", evidence: ["pièce"] },
      { key: "k", status: "pending", evidence: ["pièce", 1] },
      { key: "k", status: "pending", value: undefined },
      { key: "k", status: "pending", value: { any: ["thing"] } },
      { key: "k", status: "pending", source_url: null },
      { key: "k", status: "pending", source_url: undefined },
      { key: "k", status: "inconnu" },
      { status: "pending" },
    ]) {
      variants.push((input) => ((input.verification as Json).facts = [fact]));
    }
    for (const sourcePatch of [
      {},
      { url: undefined },
      { url: null },
      { url: 1 },
      { checked_at: null, document_type: undefined },
      { kind: null },
    ]) {
      variants.push(
        (input) => ((input.verification as Json).case_sources = [{ ...source, ...sourcePatch }]),
      );
    }
    // Tableau à trous : la case vide est lue comme `undefined`.
    variants.push((input) => {
      const issues: string[] = ["a"];
      issues[2] = "c";
      (input.verification as Json).issues = issues;
    });
    for (const change of variants) {
      const input = clone();
      change(input);
      expectSameReading(input);
    }
  });

  it("rendent une liste de pièces neuve à chaque lecture", () => {
    const input = {
      ...BASE,
      verification: { ...BASE.verification, facts: [{ key: "k", status: "pending" }] },
    };
    const first = parseSaleProcedure(input);
    const second = parseSaleProcedure(input);
    expect(first?.verification.facts[0].evidence).toEqual([]);
    expect(first?.verification.facts[0].evidence).not.toBe(second?.verification.facts[0].evidence);
  });
});

describe("procédure de vente : type et dépendances de sale-procedure.ts", () => {
  // Vérifié par le compilateur (`npx tsc --noEmit`), pas à l'exécution : un écart entre le type écrit
  // à la main et celui que déduit le schéma fait échouer la compilation.
  it("écrit à la main le type que déduit le schéma, dans les deux sens", () => {
    type Inferred = z.infer<typeof saleProcedureSchema>;
    expectTypeOf<Inferred>().toEqualTypeOf<SaleProcedure>();
    expectTypeOf<SaleProcedure>().toEqualTypeOf<Inferred>();
    expectTypeOf<
      Inferred["verification"]["case_sources"][number]
    >().toEqualTypeOf<SaleProcedureSource>();
    expectTypeOf<SaleProcedureSource>().toEqualTypeOf<
      Inferred["verification"]["regulatory_sources"][number]
    >();
    expectTypeOf<Inferred["state_sale_method"]>().toEqualTypeOf<StateSaleMethod>();
    expectTypeOf<StateSaleMethod>().toEqualTypeOf<Inferred["state_sale_method"]>();
  });

  it("n'importe ni le schéma de référence ni zod, même pour un type", () => {
    const file = join(process.cwd(), "src/lib/sale-procedure.ts");
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const specifiers: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        specifiers.push(node.moduleSpecifier.text);
      }
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        specifiers.push(node.arguments[0].text);
      }
      if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      ) {
        specifiers.push(node.argument.literal.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((name) => /sale-procedure-schema$|^zod(?:\/|$)/.test(name))).toEqual(
      [],
    );
  });
});
