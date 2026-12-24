import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SORT_CLAUSES } from "@/lib/queries";
import type { SortKey } from "@/lib/types";
import { RPC_LIMITS } from "./preview-search-request";

/**
 * `RPC_LIMITS` recopie les bornes que la fonction SQL de recherche publique contrôle (au-delà, elle
 * lève 22023 et la route répondrait 503 au lieu de 400), et `SORT_CLAUSES` ses tris choisis. Ce test
 * relit la migration qui définit la fonction et compare les deux : si l'un change d'un côté
 * seulement, il échoue.
 */
const MIGRATIONS = path.join(process.cwd(), "supabase", "migrations");
const VALIDATION_MESSAGE = "Invalid or oversized preview search parameters.";
/** Dernière migration qui définit chaque fonction. */
const LAST_DEFINITIONS = {
  3: "20261228100000_search_strict_chosen_sort.sql",
  4: "20270103180000_search_preview_pepite_filter.sql",
} as const;

const migrationNames = () =>
  readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort();
const read = (name: string) => readFileSync(path.join(MIGRATIONS, name), "utf8");

/** Corps de `app_private.search_auction_sales_preview_v<version>` dans la dernière définition. */
function functionBody(version: 3 | 4): string {
  const source = read(LAST_DEFINITIONS[version]);
  const start = source.indexOf(
    `function app_private.search_auction_sales_preview_v${version}(\n  p_departments`,
  );
  if (start < 0) throw new Error(`v${version} introuvable dans ${LAST_DEFINITIONS[version]}`);
  return source.slice(start, source.indexOf("$function$;", start));
}

/** Bloc de validation de `app_private.search_auction_sales_preview_v<version>`. */
function validationBlock(version: 3 | 4): string {
  const body = functionBody(version);
  const end = body.indexOf(VALIDATION_MESSAGE);
  expect(end, `validation de v${version} introuvable`).toBeGreaterThan(-1);
  return body.slice(body.indexOf("begin"), end);
}

const numbers = (block: string, pattern: RegExp) =>
  [...block.matchAll(pattern)].map((match) => Number(match[1]));

describe("bornes de la fonction SQL de recherche publique", () => {
  it("aucune migration plus récente ne réécrit ces bornes", () => {
    // Une migration plus récente qui réécrirait ces bornes doit être lue à sa place : on le fait
    // échouer ici plutôt que de comparer en silence à une définition périmée. 20261027100200
    // réécrit le corps des fonctions de recherche (visibilité sans raw_payload) en relisant leur
    // définition en base (pg_get_functiondef) : les bornes sont conservées et le message de
    // validation n'apparaît pas dans son texte. Les migrations de LAST_DEFINITIONS récrivent
    // ensuite les corps en entier.
    const names = migrationNames();
    const defining = names.filter((name) => read(name).includes(VALIDATION_MESSAGE));
    expect(defining.slice(-2)).toEqual(Object.values(LAST_DEFINITIONS));
    const rewrite = names.find((name) => name.startsWith("20261027100200_"));
    expect(rewrite).toBeDefined();
    expect(read(rewrite!)).toContain("search_auction_sales_preview_v3");
    expect(read(rewrite!)).not.toContain(VALIDATION_MESSAGE);
  });

  it.each([3, 4] as const)(
    "v%i : les bornes de la migration sont celles de RPC_LIMITS",
    (version) => {
      const block = validationBlock(version);

      // Nombre d'éléments : départements, mots-clés, types de bien, statuts.
      expect(numbers(block, /cardinality\(p_\w+\), 0\) > (\d+)/g)).toEqual([
        RPC_LIMITS.departments,
        RPC_LIMITS.keywords,
        RPC_LIMITS.propertyTypes,
        RPC_LIMITS.statuses,
      ]);

      // Longueur d'un élément : départements, mots-clés, types de bien, puis statuts.
      expect(
        numbers(
          block,
          /max\(length\(item\.value\)\) from unnest\(p_\w+\) as item\(value\)\), 0\) > (\d+)/g,
        ),
      ).toEqual([
        RPC_LIMITS.listItemLength,
        RPC_LIMITS.listItemLength,
        RPC_LIMITS.listItemLength,
        RPC_LIMITS.statusLength,
      ]);

      const scalar = (name: string) =>
        numbers(block, new RegExp(`length\\(coalesce\\(${name}, ''\\)\\) > (\\d+)`, "g"));
      expect(scalar("p_city")).toEqual([RPC_LIMITS.city]);
      expect(scalar("p_postal_code")).toEqual([RPC_LIMITS.postalCode]);
      expect(scalar("p_tribunal")).toEqual([RPC_LIMITS.tribunal]);
      expect(scalar("p_sort")).toEqual([RPC_LIMITS.sort]);

      expect(numbers(block, /coalesce\(p_limit, \d+\) < (\d+)/g)).toEqual([1]);
      expect(numbers(block, /coalesce\(p_limit, \d+\) > (\d+)/g)).toEqual([RPC_LIMITS.maxLimit]);
      expect(numbers(block, /coalesce\(p_offset, \d+\) < (\d+)/g)).toEqual([0]);
      expect(numbers(block, /coalesce\(p_offset, \d+\) > (\d+)/g)).toEqual([RPC_LIMITS.maxOffset]);
    },
  );
});

const quotedSorts = (list: string) => [...list.matchAll(/'(\w+)'/g)].map((match) => match[1]);

describe("tris de la fonction SQL de recherche publique et SORT_CLAUSES", () => {
  const bodies = [functionBody(3), functionBody(4)];
  // La liste des tris choisis, recopiée dans chaque « coalesce(p_sort, '') not in (...) ».
  const lists = bodies.flatMap((body) =>
    [...body.matchAll(/coalesce\(p_sort, ''\) not in \(([^)]*)\)/g)].map((match) => match[1]),
  );
  const chosen = quotedSorts(lists[0] ?? "");

  it("les six copies de la liste des tris choisis sont identiques", () => {
    expect(lists).toHaveLength(6);
    expect(new Set(lists).size).toBe(1);
    expect(chosen.length).toBeGreaterThan(0);
  });

  it("chaque tri choisi a sa ligne dans les deux fonctions, et aucun autre", () => {
    for (const body of bodies) {
      const cases = [...body.matchAll(/case when p_sort = '(\w+)' then/g)].map((match) => match[1]);
      expect(cases).toEqual(chosen);
    }
  });

  it("chaque tri choisi est un tri de SORT_CLAUSES sans rang de position ; le tri par défaut n'en est pas", () => {
    expect(chosen).not.toContain("completeness_desc");
    for (const sort of chosen) {
      expect(Object.keys(SORT_CLAUSES)).toContain(sort);
      expect(SORT_CLAUSES[sort as SortKey][0].column, sort).not.toBe("coordinates_rank");
    }
  });
});
