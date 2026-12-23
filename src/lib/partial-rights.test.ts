import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MARKET_GAP_BAND_LABELS } from "@/lib/market-gap-band";
import {
  PARTIAL_RIGHTS_KINDS_SELECT,
  PARTIAL_RIGHTS_MENTION,
  PARTIAL_RIGHTS_PRICE_WARNING,
  partialRightKinds,
  partialRightsEstimateReason,
  type PartialRightKind,
} from "@/lib/partial-rights";

const KINDS: PartialRightKind[] = ["bare_ownership", "usufruct", "undivided_share"];

describe("partialRightKinds", () => {
  it("garde les trois codes du pipeline, toujours dans le même ordre et sans doublon", () => {
    expect(partialRightKinds(KINDS)).toEqual(KINDS);
    expect(partialRightKinds(["undivided_share", "bare_ownership", "bare_ownership"])).toEqual([
      "bare_ownership",
      "undivided_share",
    ]);
  });

  it.each([
    null,
    undefined,
    [],
    {},
    "bare_ownership",
    { bare_ownership: true },
    ["full_ownership"],
    [null, 1, ["usufruct"]],
  ])("ne lit rien dans %j", (value) => {
    expect(partialRightKinds(value)).toEqual([]);
  });

  it("lit les mêmes codes que le pipeline et que la bande publique de la base", () => {
    const pipeline = readFileSync("services/data-pipeline/src/property_rights.py", "utf8");
    const written = [
      ...pipeline.matchAll(/^(?:BARE_OWNERSHIP|USUFRUCT|UNDIVIDED_SHARE) = "([a-z_]+)"$/gm),
    ].map((match) => match[1]);
    expect(written).toEqual(KINDS);
    for (const name of [
      "20270103110000_public_market_gap_band_partial_rights.sql",
      "20270103200000_sale_partial_rights_column.sql",
    ]) {
      const migration = readFileSync(`supabase/migrations/${name}`, "utf8");
      expect(migration, name).toContain(`?| array[${KINDS.map((kind) => `'${kind}'`).join(", ")}]`);
    }
  });

  it("demande la liste des codes, jamais l'extrait de l'annonce", () => {
    expect(PARTIAL_RIGHTS_KINDS_SELECT).toBe(
      "property_rights_kinds:raw_payload->property_rights->kinds",
    );
  });
});

describe("textes", () => {
  it("dit ce que l'annonce mentionne, sans trancher quand deux droits sont cités", () => {
    expect(partialRightsEstimateReason(["bare_ownership"])).toBe(
      "l’annonce mentionne une nue-propriété, et l’estimation est calculée pour une pleine propriété",
    );
    expect(partialRightsEstimateReason(["bare_ownership", "usufruct"])).toContain(
      "l’annonce mentionne une nue-propriété et un usufruit,",
    );
    expect(partialRightsEstimateReason(KINDS)).toContain(
      "une nue-propriété, un usufruit et une quote-part,",
    );
  });

  it("n'emploie aucun mot interdit et n'affirme pas une pleine propriété vérifiée", () => {
    for (const text of [
      partialRightsEstimateReason(KINDS),
      PARTIAL_RIGHTS_MENTION,
      PARTIAL_RIGHTS_PRICE_WARNING,
      MARKET_GAP_BAND_LABELS.partial_rights,
    ]) {
      expect(text).not.toMatch(/conseil|recommand|garanti|idéal|bonne affaire|décote|vérifiée/i);
      expect(text).toMatch(/^l’annonce mentionne /i);
    }
  });
});
