import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isRiskAbout,
  isRiskJudged,
  MAJOR_WORKS_SEVERITY,
  PIPELINE_RISK_LABELS,
} from "./pipeline-risks";

it("le sujet se lit au libellé, sans tenir compte de la casse", () => {
  expect(isRiskAbout({ risk_label: " Amiante " }, "asbestos")).toBe(true);
  expect(isRiskAbout({ risk_label: "DPE" }, "energy")).toBe(true);
  expect(isRiskAbout({ risk_label: "plomb" }, "asbestos")).toBe(false);
});

it("un risque est jugé quand un constat porte sur son sujet", () => {
  expect(isRiskJudged({ risk_label: "travaux" }, [{ subject: "desordres" }])).toBe(true);
  expect(isRiskJudged({ risk_label: "copropriété" }, [{ subject: "copropriete" }])).toBe(true);
  expect(isRiskJudged({ risk_label: "amiante" }, [{ subject: "plomb" }])).toBe(false);
});

describe("contrat avec le pipeline (`asset_normalization.py`)", () => {
  const python = readFileSync(
    join(process.cwd(), "services/data-pipeline/src/asset_normalization.py"),
    "utf8",
  );
  const riskPatterns = python.match(/^RISK_PATTERNS = \{\n([\s\S]*?)^\}$/m)?.[1] ?? "";
  const worksSeverity =
    python.match(/^def _works_severity\(context: str\) -> int:\n([\s\S]*?)^(?=\S)/m)?.[1] ?? "";

  it("les sujets sont ceux du pipeline, sous deux familles", () => {
    const keys = (indent: number) =>
      [...riskPatterns.matchAll(new RegExp(`^ {${indent}}"([^"]+)":`, "gm"))].map(([, key]) => key);
    expect(Object.values(PIPELINE_RISK_LABELS).sort()).toEqual(keys(8).sort());
    expect(keys(4)).toEqual(["legal", "physical"]);
  });

  it("la gravité des travaux importants est la plus haute que le pipeline donne aux travaux", () => {
    const returned = [...worksSeverity.matchAll(/^\s+return (\d+)$/gm)].map(([, value]) =>
      Number(value),
    );
    expect(Math.max(...returned)).toBe(MAJOR_WORKS_SEVERITY);
    // Elle couvre les gros travaux et les dégâts des eaux, dont les infiltrations : motifs lus dans
    // les seules branches `if` qui la rendent.
    const majorBranches = [...worksSeverity.matchAll(/^\s+if ([\s\S]*?)^\s+return (\d+)$/gm)]
      .filter(([, , value]) => Number(value) === MAJOR_WORKS_SEVERITY)
      .map(([, condition]) => condition)
      .join("\n");
    for (const fragment of ["gros\\s+travaux", "infiltrations?", "d[ée]g[aâ]t\\s+des\\s+eaux"]) {
      expect(majorBranches).toContain(fragment);
    }
  });
});
