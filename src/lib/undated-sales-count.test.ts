import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Durée maximale de 180 jours des ventes masquées sans date. Le comptage se lit avant la migration : il ne peut pas appeler
 * sa fonction, donc il en recopie la lecture. Ces textes doivent changer ensemble.
 */
const MIGRATION = readFileSync(
  "supabase/migrations/20270104190000_purge_undated_sales_no_longer_shown.sql",
  "utf8",
);
const COUNT = readFileSync(
  "supabase/repairs/20270104160100_count_undated_sales_no_longer_shown.sql",
  "utf8",
);
const DATABASE_TEST = readFileSync("supabase/tests/973_undated_sales_reading_limit.sql", "utf8");

function between(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  expect(from, start).toBeGreaterThan(-1);
  expect(to, end).toBeGreaterThan(from);
  return text.slice(from, to);
}

describe("comptage des ventes que la durée de 180 jours supprime", () => {
  it.each([
    [
      "la dernière lecture",
      "greatest(coalesce(sale.last_seen_at, sale.updated_at)",
      "as last_read_at",
    ],
    ["les lectures des collectes", "select max(item.discovered_at) as last_at", "as collected"],
    ["la vente reportée", "select coalesce(sale.status, '') = 'postponed'", "as announced"],
    [
      "le jour à partir duquel une date retient",
      "- case when announced.postponed",
      "as dates_from",
    ],
    ["les dates écrites", "select stated.value #>> '{}' as text", "as given"],
    ["la durée", "- interval '4320 hours'", ","],
  ])("%s : le même texte que la migration", (_, start, end) => {
    expect(COUNT).toContain(between(MIGRATION, start, end).replaceAll("p_now", "now()"));
  });

  it("les traces des comptes ont les mêmes conditions dans les deux tableaux", () => {
    const [first, second] = COUNT.split("with undated as (").map((table) =>
      between(table, "exists (select 1 from public.user_favorites", "as bridge_conflict"),
    );
    expect(first).toBe(second);
  });

  it("le test de la base exécute le comptage lui-même", () => {
    const counted = between(COUNT, "with kept as (", "\nselect case when");
    expect(DATABASE_TEST).toContain(counted);
  });
});
