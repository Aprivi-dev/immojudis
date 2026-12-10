// Miroir des champs de suivi exclus de l'empreinte `v3` (TRACKING_PATHS) : chacun doit être écrit, sous
// ce nom et à cet endroit, par le pipeline ou la vue qui le produit. Si le pipeline renomme ou déplace
// l'un d'eux, ce test échoue et dit quel chemin revoir dans source-integrity.ts.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TRACKING_PATHS } from "./source-integrity";

const root = resolve(__dirname, "../../..");
const files = {
  freshness: "services/data-pipeline/src/freshness.py",
  runner: "services/data-pipeline/src/autonomous_runner.py",
  presenceJson: "supabase/migrations/20261008102630_materialize_source_presence.sql",
  procedure: "services/data-pipeline/src/sale_procedure.py",
  profiles: "services/data-pipeline/src/extraction_profiles.py",
} as const;
const text = Object.fromEntries(
  Object.entries(files).map(([name, path]) => [name, readFileSync(resolve(root, path), "utf8")]),
) as Record<keyof typeof files, string>;

type Proof = [keyof typeof files, RegExp];

/** Pour chaque forme de chemin, les écritures qui le produisent. Toutes les règles qui s'appliquent valent. */
const writers: { path: RegExp; proofs: Proof[] }[] = [
  {
    path: /^source_checks$/,
    proofs: [["freshness", /payload\["source_checks"\]\[url\] = check/]],
  },
  ...["availability", "attempted_at", "checked_at", "run_id"].map((key) => ({
    path: new RegExp(`^source_presence\\.\\*\\.${key}$`),
    proofs: [
      // record_source_presence réécrit la colonne à chaque passage…
      ["runner", new RegExp(`\\b${key}=(case when %s then )?excluded\\.${key}\\b`)],
      // …et auction_sale_source_presence_json la projette sous ce nom.
      ["presenceJson", new RegExp(`'${key}', presence\\.${key}\\b`)],
    ] satisfies Proof[],
  })),
  {
    path: /^source_blocks\.sale_procedure\./,
    proofs: [["procedure", /source_blocks\["sale_procedure"\] = procedure/]],
  },
  {
    path: /sale_procedure\.verification\.verified_at$/,
    proofs: [["procedure", /"verification": \{\s*"status": status,\s*"verified_at": checked_at,/]],
  },
  {
    path: /sale_procedure\.verification\.regulatory_sources\[\]\.checked_at$/,
    proofs: [
      ["procedure", /"verification": \{[\s\S]{0,300}?"regulatory_sources": regulatory_sources,/],
      ["procedure", /def _regulatory_source\([\s\S]{0,300}?"checked_at": checked_at,/],
    ],
  },
  {
    path: /\.listing_completeness\.source_field_observations\./,
    proofs: [
      [
        "profiles",
        /source_blocks\["listing_completeness"\] = \{[\s\S]{0,300}?"source_field_observations": raw_sale\["source_field_observations"\]/,
      ],
      ["profiles", /raw_sale\["source_field_observations"\] = build_source_field_observations\(/],
    ],
  },
  {
    path: /\.source_field_observations\.\*\.channels\.\*\./,
    proofs: [["profiles", /"channels": \{channel: channels\[channel\] for channel in/]],
  },
  {
    path: /\.evidence\[\]\.(captured_at|processing_at)$/,
    proofs: [
      [
        "profiles",
        /"evidence": \[\s*\{[\s\S]{0,300}?"captured_at": captured_at,\s*"processing_at": processing_at,/,
      ],
    ],
  },
  {
    path: /\.conflicts\[\]\.captured_at$/,
    proofs: [
      ["profiles", /"captured_at": item\.get\("captured_at"\) or captured_at,/],
      ["profiles", /observation\["conflicts"\] = conflict_rows\(/],
    ],
  },
];

describe("champs de suivi de l'empreinte v3 : écrits par le pipeline", () => {
  it.each(TRACKING_PATHS.map((path) => [path]))("%s", (path) => {
    const rules = writers.filter((writer) => writer.path.test(path));
    expect(rules, `aucune écriture connue pour le chemin exclu ${path}`).not.toHaveLength(0);
    for (const [file, written] of rules.flatMap((rule) => rule.proofs)) {
      expect(text[file], `${files[file]} n'écrit plus ${path} (${written})`).toMatch(written);
    }
  });
});
