import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { parseSaleProcedure } from "@/lib/sale-procedure";
import { saleProcedureSchema } from "@/lib/sale-procedure-schema";

/**
 * Le navigateur lit la procédure d'une vente avec un validateur écrit à la main
 * (`parseSaleProcedure`), le serveur et les tests gardent le schéma zod/mini de référence
 * (`saleProcedureSchema`). Les deux doivent accepter, refuser et rendre exactement la même chose :
 * mêmes valeurs, mêmes clés (et dans le même ordre), mêmes objets neufs ou repris de l'entrée. La
 * comparaison passe par les deux chemins de zod : compilé (`new Function`) et interprété, celui du
 * navigateur quand la politique de sécurité du site interdit `eval`.
 */

const BASE = EXAMPLE_SALE.source_blocks.sale_procedure;
type Json = Record<string, unknown>;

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

function expectSameReading(input: unknown) {
  const actual = parseSaleProcedure(input);
  for (const jitless of [false, true]) {
    const expected = zodRead(input, jitless);
    expect(actual === null, `accepté ? (jitless=${jitless})`).toBe(expected === null);
    expect(actual).toStrictEqual(expected);
    expect(shape(actual, input)).toStrictEqual(shape(expected, input));
  }
  return actual;
}

const clone = (): Json => structuredClone(BASE) as Json;

/** Chemins de tous les nœuds de la procédure d'exemple (clés d'objets et cases de tableaux). */
function paths(value: unknown, prefix: (string | number)[] = []): (string | number)[][] {
  if (typeof value !== "object" || value === null) return [];
  const keys: (string | number)[] = Array.isArray(value)
    ? value.map((_, index) => index)
    : Object.keys(value);
  return keys.flatMap((key) => [
    [...prefix, key],
    ...paths((value as Json)[key as string], [...prefix, key]),
  ]);
}

function parentOf(root: Json, path: (string | number)[]): Json {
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

describe("procédure de vente : validateur du navigateur et schéma zod", () => {
  it("lisent de même la procédure d'exemple", () => {
    expect(expectSameReading(BASE)).not.toBeNull();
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

  it("lisent de même chaque champ absent, de mauvais type ou de valeur inconnue", () => {
    let accepted = 0;
    let refused = 0;
    for (const path of paths(BASE)) {
      const key = path[path.length - 1];
      const removed = clone();
      const parent = parentOf(removed, path);
      if (Array.isArray(parent)) parent.splice(key as number, 1);
      else delete parent[key as string];
      if (expectSameReading(removed)) accepted += 1;
      else refused += 1;

      for (const value of ODD_VALUES) {
        const changed = clone();
        parentOf(changed, path)[key as string] = value;
        if (expectSameReading(changed)) accepted += 1;
        else refused += 1;
      }
    }
    // Les deux issues sont bien exercées : des champs facultatifs acceptent, les autres refusent.
    expect(accepted).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(500);
  });

  it("gardent de même les champs en trop, à chaque niveau, sans `__proto__`", () => {
    const objectPaths = [[] as (string | number)[], ...paths(BASE)].filter((path) => {
      const node = path.reduce<unknown>((value, key) => (value as Json)[key as string], BASE);
      return typeof node === "object" && node !== null && !Array.isArray(node);
    });
    expect(objectPaths.length).toBeGreaterThan(4);
    for (const path of objectPaths) {
      for (const extra of [{ nested: 1 }, undefined, null, "texte"]) {
        const input = clone();
        const node = path.reduce<Json>((value, key) => value[key as string] as Json, input);
        node.extra = extra;
        expect(expectSameReading(input)).not.toBeNull();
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
