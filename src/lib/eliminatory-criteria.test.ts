import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  ELIMINATORY_CRITERIA,
  ELIMINATORY_CRITERION_LABELS,
  countByState,
  criterionStateLabel,
  judgeCriteria,
  type CriterionJudgement,
  type EliminatoryCriteriaSale,
  type EliminatoryCriterion,
} from "./eliminatory-criteria";

/** Le jugement d'un seul critère. */
function judge(key: EliminatoryCriterion, sale: EliminatoryCriteriaSale) {
  const [judgement, ...rest] = judgeCriteria(sale, [key]);
  expect(rest).toEqual([]);
  return { state: judgement.state, reason: judgement.reason };
}

const risk = (risk_label: string, severity: number | null = 3) => ({ risk_label, severity });

describe("bien occupé", () => {
  it.each([
    ["occupied", "unmet", "Bien occupé selon l’annonce"],
    ["owner_occupied", "unmet", "Bien occupé selon l’annonce"],
    ["squatted", "unmet", "Bien occupé selon l’annonce"],
    ["Occupé par le saisi", "unmet", "Bien occupé selon l’annonce"],
    ["vacant", "met", "Bien libre selon l’annonce"],
    ["libre", "met", "Bien libre selon l’annonce"],
    ["rented", "met", "Bien loué selon l’annonce : relève du critère « Bien loué »"],
    ["unknown", "unknown", "Occupation non précisée"],
    ["", "unknown", "Occupation non précisée"],
    ["à préciser", "unknown", "Occupation non précisée"],
  ])("occupation « %s » : %s", (occupancy_status, state, reason) => {
    expect(judge("occupied", { occupancy_status })).toEqual({ state, reason });
  });

  it("occupation non renseignée (null) : inconnu", () => {
    expect(judge("occupied", { occupancy_status: null })).toEqual({
      state: "unknown",
      reason: "Occupation non précisée",
    });
  });
});

describe("bien loué", () => {
  it.each([
    ["rented", "unmet", "Bien loué selon l’annonce"],
    ["tenant_occupied", "unmet", "Bien loué selon l’annonce"],
    ["Loué", "unmet", "Bien loué selon l’annonce"],
    ["vacant", "met", "Bien libre selon l’annonce"],
    ["squatted", "met", "Bien occupé sans droit ni titre selon l’annonce"],
    ["owner_occupied", "met", "Bien occupé par son propriétaire selon l’annonce"],
    // Seulement « occupé » : un locataire n'est pas exclu.
    ["occupied", "unknown", "Bien occupé, sans précision sur un bail"],
    ["unknown", "unknown", "Occupation non précisée"],
  ])("occupation « %s » : %s", (occupancy_status, state, reason) => {
    expect(judge("rented", { occupancy_status })).toEqual({ state, reason });
  });
});

describe("licitation", () => {
  it.each([
    ["judicial_partition", "unmet", "Vente sur licitation"],
    ["judicial_seizure", "met", "Vente hors licitation"],
    ["insolvency", "met", "Vente hors licitation"],
    ["voluntary_notarial", "met", "Vente hors licitation"],
    ["state_sale", "met", "Vente hors licitation"],
    ["unknown", "unknown", "Cadre de la vente non précisé"],
    ["toString", "unknown", "Cadre de la vente non précisé"],
    ["JUDICIAL_PARTITION", "unknown", "Cadre de la vente non précisé"],
  ])("cadre « %s » : %s", (sale_legal_framework, state, reason) => {
    expect(judge("judicial_partition", { sale_legal_framework })).toEqual({ state, reason });
  });

  it("cadre non renseigné (null) : inconnu", () => {
    expect(judge("judicial_partition", { sale_legal_framework: null }).state).toBe("unknown");
  });
});

describe("aucune visite annoncée", () => {
  it("une visite annoncée : respecté", () => {
    expect(judge("no_visit", { visits: ["14 janvier 2027 · 10 h 00"] })).toEqual({
      state: "met",
      reason: "Visite annoncée",
    });
  });

  it("aucune visite : non respecté", () => {
    expect(judge("no_visit", { visits: [] })).toEqual({
      state: "unmet",
      reason: "Aucune visite relevée dans l’annonce",
    });
  });
});

describe("travaux lourds", () => {
  it("un risque travaux de gravité 5 : non respecté, même à côté de travaux légers", () => {
    expect(judge("heavy_works", { risks: [risk("travaux", 3), risk("travaux", 5)] })).toEqual({
      state: "unmet",
      reason: "Travaux lourds mentionnés",
    });
  });

  it.each([[4], [3], [null]])(
    "des travaux de gravité %s seulement : inconnu, jamais respecté",
    (severity) => {
      expect(judge("heavy_works", { risks: [risk("travaux", severity)] })).toEqual({
        state: "unknown",
        reason: "Travaux mentionnés, sans mention de travaux lourds",
      });
    },
  );

  it("une gravité 5 sous un autre libellé (occupation) ne compte pas", () => {
    expect(judge("heavy_works", { risks: [risk("occupation", 5)] })).toEqual({
      state: "unknown",
      reason: "Aucune mention relevée",
    });
  });
});

describe.each([
  ["easement", "servitude", "Servitude mentionnée"],
  ["asbestos", "amiante", "Présence d’amiante mentionnée"],
] as const)("%s", (key, label, mentioned) => {
  it("mentionné par le pipeline : non respecté, quelle que soit la gravité", () => {
    expect(judge(key, { risks: [risk(label, 1)] })).toEqual({ state: "unmet", reason: mentioned });
    expect(judge(key, { risks: [risk(` ${label.toUpperCase()} `, null)] })).toEqual({
      state: "unmet",
      reason: mentioned,
    });
  });

  it("rien de mentionné : inconnu, jamais respecté", () => {
    expect(judge(key, { risks: [] })).toEqual({
      state: "unknown",
      reason: "Aucune mention relevée",
    });
    expect(judge(key, { risks: [risk("copropriété"), risk("plomb")] })).toEqual({
      state: "unknown",
      reason: "Aucune mention relevée",
    });
  });
});

describe("donnée absente", () => {
  it.each(ELIMINATORY_CRITERIA)("%s : inconnu, « Donnée non disponible »", (key) => {
    expect(judge(key, {})).toEqual({ state: "unknown", reason: "Donnée non disponible" });
  });

  it("des risques non lus (null) ne sont pas « aucune mention »", () => {
    for (const key of ["heavy_works", "easement", "asbestos"] as const) {
      expect(judge(key, { risks: null })).toEqual({
        state: "unknown",
        reason: "Donnée non disponible",
      });
    }
  });
});

describe("valeurs inattendues", () => {
  const odd = (value: unknown) => value as never;

  it("une occupation qui n'est pas un texte : inconnu", () => {
    expect(judge("occupied", { occupancy_status: odd(12) }).state).toBe("unknown");
    expect(judge("rented", { occupancy_status: odd({ status: "rented" }) }).state).toBe("unknown");
  });

  it("un cadre qui n'est pas un texte : inconnu", () => {
    expect(judge("judicial_partition", { sale_legal_framework: odd(1) }).state).toBe("unknown");
  });

  it("des visites ou des risques qui ne sont pas une liste : donnée non disponible", () => {
    expect(judge("no_visit", { visits: odd("14 janvier 2027") })).toEqual({
      state: "unknown",
      reason: "Donnée non disponible",
    });
    expect(judge("asbestos", { risks: odd({ risk_label: "amiante" }) })).toEqual({
      state: "unknown",
      reason: "Donnée non disponible",
    });
  });

  it("un risque sans libellé texte, ou une gravité en texte, ne fait pas « non respecté »", () => {
    const risks = odd([
      null,
      { risk_label: 5, severity: 5 },
      { risk_label: "travaux", severity: "5" },
    ]);
    expect(judge("heavy_works", { risks })).toEqual({
      state: "unknown",
      reason: "Travaux mentionnés, sans mention de travaux lourds",
    });
    expect(judge("asbestos", { risks }).state).toBe("unknown");
  });

  it("aucun état n'est « respecté » pour les critères lus dans les risques", () => {
    const corpora: EliminatoryCriteriaSale[] = [
      {},
      { risks: null },
      { risks: [] },
      { risks: [risk("travaux", 1), risk("DPE", 1), risk("termites", 3)] },
      { risks: odd("aucun") },
    ];
    for (const sale of corpora) {
      for (const judgement of judgeCriteria(sale, ["heavy_works", "easement", "asbestos"])) {
        expect(judgement.state).not.toBe("met");
      }
    }
  });
});

describe("judgeCriteria", () => {
  const sale: EliminatoryCriteriaSale = {
    occupancy_status: "rented",
    sale_legal_framework: "judicial_partition",
    visits: [],
    risks: [risk("servitude", 2)],
  };

  it("rend les critères cochés dans l'ordre de la liste, sans doublon ni clé inconnue", () => {
    const keys = judgeCriteria(sale, [
      "easement",
      "occupied",
      "easement",
      "inconnu" as EliminatoryCriterion,
    ]).map((judgement) => judgement.key);
    expect(keys).toEqual(["occupied", "easement"]);
  });

  it("aucun critère coché : aucun jugement", () => {
    expect(judgeCriteria(sale, [])).toEqual([]);
  });

  it("juge chaque critère sur la même vente", () => {
    expect(judgeCriteria(sale, ELIMINATORY_CRITERIA)).toEqual([
      {
        key: "occupied",
        state: "met",
        reason: "Bien loué selon l’annonce : relève du critère « Bien loué »",
      },
      { key: "rented", state: "unmet", reason: "Bien loué selon l’annonce" },
      { key: "judicial_partition", state: "unmet", reason: "Vente sur licitation" },
      { key: "no_visit", state: "unmet", reason: "Aucune visite relevée dans l’annonce" },
      { key: "heavy_works", state: "unknown", reason: "Aucune mention relevée" },
      { key: "easement", state: "unmet", reason: "Servitude mentionnée" },
      { key: "asbestos", state: "unknown", reason: "Aucune mention relevée" },
    ]);
  });
});

describe("countByState", () => {
  const judgement = (state: CriterionJudgement["state"]): CriterionJudgement => ({
    key: "occupied",
    state,
    reason: "",
  });

  it("compte les états, de quoi écarter une vente dès un « non respecté » ou un « inconnu »", () => {
    expect(countByState([])).toEqual({ met: 0, unmet: 0, unknown: 0 });
    expect(
      countByState([
        judgement("met"),
        judgement("unknown"),
        judgement("unknown"),
        judgement("unmet"),
      ]),
    ).toEqual({ met: 1, unmet: 1, unknown: 2 });
  });
});

describe("libellés", () => {
  it("un libellé par critère et par état", () => {
    expect(criterionStateLabel("occupied", "unmet")).toBe("Bien occupé : non respecté");
    expect(criterionStateLabel("judicial_partition", "met")).toBe(
      "Licitation (indivision) : respecté",
    );
    expect(criterionStateLabel("asbestos", "unknown")).toBe("Amiante : inconnu");
    expect(Object.keys(ELIMINATORY_CRITERION_LABELS)).toEqual([...ELIMINATORY_CRITERIA]);
  });
});

/** Tous les textes du module : chaînes et morceaux de gabarits, lus dans sa source. */
function moduleTexts(): string[] {
  const path = join(__dirname, "eliminatory-criteria.ts");
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const texts: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) texts.push(node.text);
    if (ts.isTemplateExpression(node)) {
      texts.push(node.head.text, ...node.templateSpans.map((span) => span.literal.text));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return texts;
}

describe("neutralité", () => {
  const FORBIDDEN =
    /conseil|recommand|garanti|d[ée]cote|bonnes? affaires?|[àa] [ée]viter|compatible avec vous|id[ée]al/i;

  it("lit bien les textes du module", () => {
    expect(moduleTexts()).toEqual(
      expect.arrayContaining(["Bien occupé", "Travaux lourds mentionnés", "non respecté"]),
    );
  });

  it("aucun libellé ni aucune raison n'emploie un mot écarté", () => {
    expect(moduleTexts().filter((text) => FORBIDDEN.test(text))).toEqual([]);
  });
});
