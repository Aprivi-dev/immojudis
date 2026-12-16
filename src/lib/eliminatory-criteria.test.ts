import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  ELIMINATORY_CRITERIA,
  MAJOR_WORKS_SEVERITY,
  PIPELINE_RISK_LABELS,
  criterionStateLabel,
  judgeCriteria,
  type EliminatoryCriteriaSale,
  type EliminatoryCriterion,
} from "./eliminatory-criteria";
import { EXAMPLE_SALE } from "./example-sale";
import { visitToPrepare } from "./sale-key-facts";
import { getSaleProcedure } from "./sale-procedure";
import type { AuctionSale } from "./types";

/** Une vente dont rien n'est chargé : chaque test ne donne que la clé qu'il juge. */
const NOTHING_LOADED: EliminatoryCriteriaSale = {
  occupancyStatus: undefined,
  procedure: undefined,
  visit: undefined,
  risks: undefined,
};

/** Le jugement d'un seul critère. */
function judge(key: EliminatoryCriterion, loaded: Partial<EliminatoryCriteriaSale>) {
  const [judgement, ...rest] = judgeCriteria({ ...NOTHING_LOADED, ...loaded }, [key]);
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
    // Un bien loué n'est pas libre.
    ["rented", "unmet", "Bien loué selon l’annonce"],
    ["tenant_occupied", "unmet", "Bien loué selon l’annonce"],
    ["Loué", "unmet", "Bien loué selon l’annonce"],
    ["vacant", "met", "Bien libre selon l’annonce"],
    ["libre", "met", "Bien libre selon l’annonce"],
    ["unknown", "unknown", "Occupation non précisée"],
    ["", "unknown", "Occupation non précisée"],
    ["à préciser", "unknown", "Occupation non précisée"],
  ])("occupation « %s » : %s", (occupancyStatus, state, reason) => {
    expect(judge("occupied", { occupancyStatus })).toEqual({ state, reason });
  });

  it("occupation non renseignée (null) : inconnu", () => {
    expect(judge("occupied", { occupancyStatus: null })).toEqual({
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
  ])("occupation « %s » : %s", (occupancyStatus, state, reason) => {
    expect(judge("rented", { occupancyStatus })).toEqual({ state, reason });
  });
});

describe("licitation", () => {
  const procedure = (
    legalFramework: NonNullable<EliminatoryCriteriaSale["procedure"]>["legalFramework"],
    verificationStatus: NonNullable<EliminatoryCriteriaSale["procedure"]>["verificationStatus"],
  ) => ({ procedure: { legalFramework, verificationStatus } });

  it.each(["verified", "cross_checked", "pending", "conflict"] as const)(
    "une licitation relevée (%s) : non respecté, confirmée ou non",
    (status) => {
      expect(judge("judicial_partition", procedure("judicial_partition", status))).toEqual({
        state: "unmet",
        reason:
          status === "verified" || status === "cross_checked"
            ? "Vente sur licitation"
            : "Licitation relevée, non confirmée",
      });
    },
  );

  it.each([
    ["judicial_seizure", "verified"],
    ["insolvency", "cross_checked"],
    ["voluntary_notarial", "verified"],
    ["state_sale", "cross_checked"],
  ] as const)("un autre type de vente confirmé (%s, %s) : respecté", (framework, status) => {
    expect(judge("judicial_partition", procedure(framework, status))).toEqual({
      state: "met",
      reason: "Vente hors licitation",
    });
  });

  it.each([
    ["judicial_seizure", "pending", "Saisie immobilière"],
    ["judicial_seizure", "conflict", "Saisie immobilière"],
    ["voluntary_notarial", "pending", "Vente notariale volontaire"],
  ] as const)(
    "un autre type de vente non confirmé (%s, %s) : inconnu, avec le type relevé",
    (framework, status, label) => {
      expect(judge("judicial_partition", procedure(framework, status))).toEqual({
        state: "unknown",
        reason: `Type de vente relevé : ${label}, non confirmé`,
      });
    },
  );

  it.each(["verified", "pending"] as const)("cadre inconnu (%s) : inconnu", (status) => {
    expect(judge("judicial_partition", procedure("unknown", status))).toEqual({
      state: "unknown",
      reason: "Cadre de la vente non précisé",
    });
  });

  it("lit le cadre comme la fiche : celui de la procédure avant celui de la colonne", () => {
    const sale = {
      ...EXAMPLE_SALE,
      sale_legal_framework: "judicial_seizure",
      sale_verification_status: "cross_checked",
      sale_procedure: {
        ...(EXAMPLE_SALE.source_blocks?.sale_procedure as object),
        legal_framework: "judicial_partition",
      },
    } as AuctionSale;
    expect(judge("judicial_partition", { procedure: getSaleProcedure(sale) })).toEqual({
      state: "unmet",
      reason: "Vente sur licitation",
    });
  });

  it("une carte de la liste, sans procédure détaillée, lit les colonnes", () => {
    const card = {
      id: "carte",
      sale_legal_framework: "judicial_seizure",
      sale_verification_status: "pending",
    } as AuctionSale;
    expect(judge("judicial_partition", { procedure: getSaleProcedure(card) })).toEqual({
      state: "unknown",
      reason: "Type de vente relevé : Saisie immobilière, non confirmé",
    });
  });
});

describe("aucune visite annoncée", () => {
  it("une visite à venir : respecté", () => {
    expect(
      judge("no_visit", { visit: { kind: "next", slot: "14 janvier 2027 · 10 h 00" } }),
    ).toEqual({
      state: "met",
      reason: "Visite à venir annoncée",
    });
  });

  it("une mention de visite sans date à venir confirmée : inconnu", () => {
    expect(judge("no_visit", { visit: { kind: "toConfirm" } })).toEqual({
      state: "unknown",
      reason: "Mention de visite sans date à venir confirmée",
    });
  });

  it("aucune visite, ou une vente passée, reportée ou annulée : inconnu", () => {
    for (const visit of [{ kind: "none" } as const, null]) {
      expect(judge("no_visit", { visit })).toEqual({
        state: "unknown",
        reason: "Aucune visite à venir annoncée à ce jour",
      });
    }
  });

  describe("lu par `visitToPrepare`", () => {
    const NOW = new Date("2026-10-01T08:00:00Z");
    const visitOf = (visit_dates: string[]) =>
      visitToPrepare({ ...EXAMPLE_SALE, visit_dates } as AuctionSale, { now: NOW });

    it("une date à venir : respecté", () => {
      expect(judge("no_visit", { visit: visitOf(["2026-10-07 à 10:30"]) }).state).toBe("met");
    });

    it("un texte de visite sans jour (« Pas de visite ») n'est pas une visite", () => {
      expect(judge("no_visit", { visit: visitOf(["Pas de visite"]) })).toEqual({
        state: "unknown",
        reason: "Mention de visite sans date à venir confirmée",
      });
    });

    it("seulement des dates passées : inconnu, jamais non respecté", () => {
      expect(judge("no_visit", { visit: visitOf(["2026-09-20 à 14:00"]) }).state).toBe("unknown");
    });

    it("une date en cours de vérification ne compte pas", () => {
      const visit = visitToPrepare(EXAMPLE_SALE as AuctionSale, { now: NOW, dateBlocked: true });
      expect(judge("no_visit", { visit }).state).toBe("unknown");
    });
  });

  it("n'est jamais « non respecté »", () => {
    for (const visit of [
      { kind: "next", slot: "x" },
      { kind: "toConfirm" },
      { kind: "none" },
      null,
    ]) {
      expect(judge("no_visit", { visit: visit as never }).state).not.toBe("unmet");
    }
  });
});

describe("travaux importants ou désordres signalés", () => {
  it("un risque travaux de gravité 5 : non respecté, même à côté de travaux légers", () => {
    expect(
      judge("major_works_or_defects", { risks: [risk("travaux", 3), risk("travaux", 5)] }),
    ).toEqual({
      state: "unmet",
      reason: "Travaux importants ou désordres mentionnés",
    });
  });

  it.each([[4], [3], [null]])(
    "des travaux de gravité %s seulement : inconnu, jamais respecté",
    (severity) => {
      expect(judge("major_works_or_defects", { risks: [risk("travaux", severity)] })).toEqual({
        state: "unknown",
        reason: "Travaux mentionnés, sans gros travaux ni dégât des eaux relevés",
      });
    },
  );

  it("une gravité 5 sous un autre libellé (occupation) ne compte pas", () => {
    expect(judge("major_works_or_defects", { risks: [risk("occupation", 5)] })).toEqual({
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

describe("donnée non chargée", () => {
  it.each(ELIMINATORY_CRITERIA)("%s : inconnu, « Donnée non disponible »", (key) => {
    expect(judge(key, {})).toEqual({ state: "unknown", reason: "Donnée non disponible" });
  });

  it("des risques non lus (null) ne sont pas « aucune mention »", () => {
    for (const key of ["major_works_or_defects", "easement", "asbestos"] as const) {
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
    expect(judge("occupied", { occupancyStatus: odd(12) }).state).toBe("unknown");
    expect(judge("rented", { occupancyStatus: odd({ status: "rented" }) }).state).toBe("unknown");
  });

  it("des risques qui ne sont pas une liste : donnée non disponible", () => {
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
    expect(judge("major_works_or_defects", { risks })).toEqual({
      state: "unknown",
      reason: "Travaux mentionnés, sans gros travaux ni dégât des eaux relevés",
    });
    expect(judge("asbestos", { risks }).state).toBe("unknown");
  });

  it("aucun état n'est « respecté » pour les critères lus dans les risques", () => {
    const corpora: EliminatoryCriteriaSale["risks"][] = [
      undefined,
      null,
      [],
      [risk("travaux", 1), risk("DPE", 1), risk("termites", 3)],
      odd("aucun"),
    ];
    for (const risks of corpora) {
      for (const judgement of judgeCriteria({ ...NOTHING_LOADED, risks }, [
        "major_works_or_defects",
        "easement",
        "asbestos",
      ])) {
        expect(judgement.state).not.toBe("met");
      }
    }
  });
});

describe("judgeCriteria", () => {
  const sale: EliminatoryCriteriaSale = {
    occupancyStatus: "rented",
    procedure: { legalFramework: "judicial_partition", verificationStatus: "verified" },
    visit: { kind: "none" },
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
      { key: "occupied", state: "unmet", reason: "Bien loué selon l’annonce" },
      { key: "rented", state: "unmet", reason: "Bien loué selon l’annonce" },
      { key: "judicial_partition", state: "unmet", reason: "Vente sur licitation" },
      { key: "no_visit", state: "unknown", reason: "Aucune visite à venir annoncée à ce jour" },
      { key: "major_works_or_defects", state: "unknown", reason: "Aucune mention relevée" },
      { key: "easement", state: "unmet", reason: "Servitude mentionnée" },
      { key: "asbestos", state: "unknown", reason: "Aucune mention relevée" },
    ]);
  });

  it("la fiche d'exemple, lue par les règles de la fiche", () => {
    const example = EXAMPLE_SALE as AuctionSale;
    const judgements = judgeCriteria(
      {
        occupancyStatus: example.occupancy_status,
        procedure: getSaleProcedure(example),
        visit: visitToPrepare(example, { now: new Date("2026-10-01T08:00:00Z") }),
        risks: example.risks,
      },
      ["judicial_partition", "no_visit"],
    );
    expect(judgements).toEqual([
      { key: "judicial_partition", state: "met", reason: "Vente hors licitation" },
      { key: "no_visit", state: "met", reason: "Visite à venir annoncée" },
    ]);
  });
});

describe("libellés", () => {
  it("un libellé par critère et par état", () => {
    expect(criterionStateLabel("occupied", "unmet")).toBe("Bien occupé : non respecté");
    expect(criterionStateLabel("judicial_partition", "met")).toBe(
      "Licitation (indivision) : respecté",
    );
    expect(criterionStateLabel("major_works_or_defects", "unknown")).toBe(
      "Travaux importants ou désordres signalés : inconnu",
    );
    expect(criterionStateLabel("asbestos", "unknown")).toBe("Amiante : inconnu");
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

  it("lit les deux passages du pipeline", () => {
    expect(riskPatterns).toContain('"occupation"');
    expect(worksSeverity).toContain("return 0");
  });

  it.each(Object.values(PIPELINE_RISK_LABELS))(
    "le libellé de risque « %s » est un libellé du pipeline",
    (label) => {
      expect(riskPatterns).toMatch(new RegExp(`^\\s+"${label}": [r(]`, "m"));
    },
  );

  it("la gravité des travaux importants est la plus haute que le pipeline donne aux travaux", () => {
    const returned = [...worksSeverity.matchAll(/^\s+return (\d+)$/gm)].map(([, value]) =>
      Number(value),
    );
    expect(Math.max(...returned)).toBe(MAJOR_WORKS_SEVERITY);
    // Elle couvre les gros travaux et les dégâts des eaux, dont les infiltrations.
    const majorBranch = worksSeverity.slice(
      0,
      worksSeverity.indexOf(`return ${MAJOR_WORKS_SEVERITY}`),
    );
    for (const fragment of ["gros\\s+travaux", "infiltrations?", "d[ée]g[aâ]t\\s+des\\s+eaux"]) {
      expect(majorBranch).toContain(fragment);
    }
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
  // « Décote » et « bonne affaire » sont écartés de tout `src/` par `vocabulary.test.ts`.
  const FORBIDDEN = /conseil|recommand|garanti|[àa] [ée]viter|compatible avec vous|id[ée]al/i;

  it("lit bien les textes du module", () => {
    expect(moduleTexts()).toEqual(
      expect.arrayContaining([
        "Bien occupé",
        "Travaux importants ou désordres mentionnés",
        "non respecté",
      ]),
    );
  });

  it("aucun libellé ni aucune raison n'emploie un mot écarté", () => {
    expect(moduleTexts().filter((text) => FORBIDDEN.test(text))).toEqual([]);
  });
});
