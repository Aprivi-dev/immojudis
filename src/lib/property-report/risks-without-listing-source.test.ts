import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import {
  LISTING_SOURCE_PATTERNS,
  PIECE_DOCUMENT_TYPES,
  RISK_PROOF_KEYS,
  risksWithoutListingSource,
} from "@/lib/property-report/entitlements";

/**
 * The same rule, twice: `risksWithoutListingSource` (server side: reports, PDF) and
 * `app_private.risks_without_listing_source(jsonb)` (`v_auction_sales_unlocked`, migration 20270105001700).
 * The cases are those of the database test, read from its file: input, output, name.
 */
const DATABASE_TEST = readFileSync(
  new URL("../../../supabase/tests/9993_unlocked_sale_risks.sql", import.meta.url),
  "utf8",
);
const MIGRATION = readFileSync(
  new URL("../../../supabase/migrations/20270105001700_unlocked_sale_risks.sql", import.meta.url),
  "utf8",
);
const sqlList = (before: string) =>
  [
    ...MIGRATION.split(`${before} in (`)[1]!
      .split(")")[0]!
      .matchAll(/'(\w+)'/g),
  ].map(([, word]) => word);
const CASES = [
  ...DATABASE_TEST.matchAll(
    /\$risks\$([^$]*)\$risks\$::jsonb\),\s*\$served\$([^$]*)\$served\$::jsonb, '((?:[^']|'')+)'/g,
  ),
].map(([, input, served, name]) => ({
  name: name!.replaceAll("''", "'"),
  input: JSON.parse(input!) as unknown,
  served: JSON.parse(served!) as unknown,
}));

describe("risks without the listing source: TypeScript and SQL parity", () => {
  it("reads every case of the database test", () => {
    expect(CASES).toHaveLength(6);
  });

  it.each(CASES)("$name", ({ input, served }) => {
    expect(risksWithoutListingSource(input)).toEqual(served);
  });

  it("lists the same piece types and the same keys in the SQL function", () => {
    expect(sqlList("'document_type'")).toEqual([...PIECE_DOCUMENT_TYPES]);
    expect(sqlList("entry.key")).toEqual([...RISK_PROOF_KEYS]);
  });

  it("reads the source in a text with the same expressions in the SQL function", () => {
    for (const pattern of LISTING_SOURCE_PATTERNS) expect(MIGRATION).toContain(`'${pattern}'`);
  });

  it("changes nothing the second time (the view, then the server)", () => {
    for (const { served } of CASES) expect(risksWithoutListingSource(served)).toEqual(served);
  });

  it("keeps the pieces and the texts of the example sale", () => {
    const [occupation] = risksWithoutListingSource(EXAMPLE_SALE.risks);
    expect(occupation).toMatchObject({
      risk_label: "Occupation à confirmer",
      evidence: EXAMPLE_SALE.risks[0]!.evidence,
      occurrences: [{ document_url: "/ressources", page_number: 3 }],
    });
  });
});
