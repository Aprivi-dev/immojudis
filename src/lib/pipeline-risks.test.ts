import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FindingSubject } from "./document-findings";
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

it("un risque est jugé quand un constat cité porte sur son sujet", () => {
  const proofs = [{ quote: "…", label: "", documentType: "pv_huissier", page: 1, href: null }];
  expect(isRiskJudged({ risk_label: "travaux" }, [{ subject: "desordres", proofs }])).toBe(true);
  expect(isRiskJudged({ risk_label: "copropriété" }, [{ subject: "copropriete", proofs }])).toBe(
    true,
  );
  expect(isRiskJudged({ risk_label: "amiante" }, [{ subject: "plomb", proofs }])).toBe(false);
  expect(isRiskJudged({ risk_label: "amiante" }, [{ subject: "amiante", proofs: [] }])).toBe(false);
});

describe("contrat avec les constats du pipeline (`sale_risks.py`)", () => {
  const python = readFileSync(
    join(process.cwd(), "services/data-pipeline/src/sale_risks.py"),
    "utf8",
  );
  const subjectRisks = python.match(/^SUBJECT_RISKS = \{\n([\s\S]*?)^\}$/m)?.[1] ?? "";

  it("chaque risque est jugé par le sujet dont le pipeline le tire, et par lui seul", () => {
    const pairs = [...subjectRisks.matchAll(/^ {4}"([^"]+)": \("[^"]+", "([^"]+)", \d+\),$/gm)].map(
      ([, subject, label]) => ({ subject: subject as FindingSubject, label }),
    );
    expect(pairs).toHaveLength(Object.keys(PIPELINE_RISK_LABELS).length);
    const proofs = [{ quote: "…", label: "", documentType: "dpe", page: 1, href: null }];
    for (const risk of pairs) {
      const judges = pairs.filter(({ subject }) =>
        isRiskJudged({ risk_label: risk.label }, [{ subject, proofs }]),
      );
      expect(judges).toEqual([risk]);
    }
  });

  it("la gravité des travaux importants est celle des désordres graves", () => {
    const severe = python.match(/\("desordres", "severe"\): (\d+)/)?.[1];
    expect(Number(severe)).toBe(MAJOR_WORKS_SEVERITY);
  });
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
