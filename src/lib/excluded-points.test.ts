import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  MAJOR_WORKS_SEVERITY,
  PIPELINE_RISK_LABELS,
  contraryPointsNote,
  excludedPointVerdictLabel,
  excludedPointsHides,
  excludedPointsRead,
  excludedPointsSaleOf,
  judgeExcludedPoints,
  type ExcludedPointJudgement,
  type ExcludedPointsSale,
} from "./excluded-points";
import { EXCLUDED_POINTS, type ExcludedPoint } from "./excluded-points-list";
import { EXAMPLE_SALE } from "./example-sale";
import { visitToPrepare } from "./sale-key-facts";
import { getSaleProcedure } from "./sale-procedure";
import type { AuctionSale } from "./types";

/** Une vente dont rien n'est chargé : chaque test ne donne que la clé qu'il juge. */
const NOTHING_LOADED: ExcludedPointsSale = {
  occupancyStatus: undefined,
  procedure: undefined,
  visit: undefined,
  risks: undefined,
};

/** Le jugement d'un seul point. */
function judge(key: ExcludedPoint, loaded: Partial<ExcludedPointsSale>) {
  const [judgement, ...rest] = judgeExcludedPoints({ ...NOTHING_LOADED, ...loaded }, [key]);
  expect(rest).toEqual([]);
  return { state: judgement.state, reason: judgement.reason };
}

const risk = (risk_label: string, severity: number | null = 3) => ({ risk_label, severity });

describe("bien occupé", () => {
  it.each([
    ["occupied", "contrary", "Bien occupé selon l’annonce"],
    ["owner_occupied", "contrary", "Bien occupé selon l’annonce"],
    ["squatted", "contrary", "Bien occupé selon l’annonce"],
    ["Occupé par le saisi", "contrary", "Bien occupé selon l’annonce"],
    // Un bien loué n'est pas libre.
    ["rented", "contrary", "Bien loué selon l’annonce"],
    ["tenant_occupied", "contrary", "Bien loué selon l’annonce"],
    ["Loué", "contrary", "Bien loué selon l’annonce"],
    ["vacant", "compatible", "Bien libre selon l’annonce"],
    ["libre", "compatible", "Bien libre selon l’annonce"],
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
    ["rented", "contrary", "Bien loué selon l’annonce"],
    ["tenant_occupied", "contrary", "Bien loué selon l’annonce"],
    ["Loué", "contrary", "Bien loué selon l’annonce"],
    ["vacant", "compatible", "Bien libre selon l’annonce"],
    ["squatted", "compatible", "Bien occupé sans droit ni titre selon l’annonce"],
    ["owner_occupied", "compatible", "Bien occupé par son propriétaire selon l’annonce"],
    // Seulement « occupé » : un locataire n'est pas exclu.
    ["occupied", "unknown", "Bien occupé, sans précision sur un bail"],
    ["unknown", "unknown", "Occupation non précisée"],
  ])("occupation « %s » : %s", (occupancyStatus, state, reason) => {
    expect(judge("rented", { occupancyStatus })).toEqual({ state, reason });
  });
});

describe("licitation", () => {
  const procedure = (
    legalFramework: NonNullable<ExcludedPointsSale["procedure"]>["legalFramework"],
  ) => ({
    procedure: { legalFramework },
  });

  it("une licitation relevée : contraire", () => {
    expect(judge("judicial_partition", procedure("judicial_partition"))).toEqual({
      state: "contrary",
      reason: "Licitation relevée",
    });
  });

  // Le statut de vérification confirme le lieu de la vente, pas son cadre : il n'y change rien.
  it.each([
    ["judicial_seizure", "Type de vente relevé : saisie immobilière"],
    ["insolvency", "Type de vente relevé : liquidation ou procédure collective"],
    ["voluntary_notarial", "Type de vente relevé : vente notariale volontaire"],
    ["state_sale", "Type de vente relevé : vente de l’État"],
  ] as const)("un autre type de vente (%s) : inconnu, avec le type relevé", (framework, reason) => {
    expect(judge("judicial_partition", procedure(framework))).toEqual({ state: "unknown", reason });
  });

  it("cadre inconnu, ou hors de la liste des cadres : inconnu, sans « undefined »", () => {
    for (const framework of ["unknown", "licitation", "", null, 3, "toString"]) {
      expect(judge("judicial_partition", procedure(framework as never))).toEqual({
        state: "unknown",
        reason: "Cadre de la vente non précisé",
      });
    }
  });

  /** La fiche d'exemple (colonnes : saisie « recoupée »), avec ce cadre dans sa procédure. */
  const readByTheSalePage = (legal_framework: string) => ({
    procedure: getSaleProcedure({
      ...EXAMPLE_SALE,
      sale_procedure: {
        ...(EXAMPLE_SALE.source_blocks?.sale_procedure as object),
        legal_framework,
      },
    } as AuctionSale),
  });

  // Ce que le pipeline rend pour « vente sur licitation… poursuivie selon les règles de la saisie
  // immobilière » : la saisie, cherchée d'abord, et un statut confirmé qui porte sur le lieu.
  it("une saisie relevée sur une vente au statut confirmé : inconnu, jamais compatible", () => {
    expect(judge("judicial_partition", readByTheSalePage("judicial_seizure"))).toEqual({
      state: "unknown",
      reason: "Type de vente relevé : saisie immobilière",
    });
  });

  it("lit le cadre comme la fiche : celui de la procédure avant celui de la colonne", () => {
    expect(judge("judicial_partition", readByTheSalePage("judicial_partition"))).toEqual({
      state: "contrary",
      reason: "Licitation relevée",
    });
  });
});

describe("aucune visite annoncée", () => {
  it("une visite à venir : compatible", () => {
    expect(
      judge("no_visit", { visit: { kind: "next", slot: "14 janvier 2027 · 10 h 00" } }),
    ).toEqual({
      state: "compatible",
      reason: "Visite à venir annoncée",
    });
  });

  it("une mention de visite sans date à venir confirmée : inconnu", () => {
    expect(judge("no_visit", { visit: { kind: "toConfirm" } })).toEqual({
      state: "unknown",
      reason: "Mention de visite sans date à venir confirmée",
    });
  });

  it("aucune visite publiée : inconnu", () => {
    expect(judge("no_visit", { visit: { kind: "none" } })).toEqual({
      state: "unknown",
      reason: "Aucune visite publiée pour l’instant ; une visite peut encore être annoncée",
    });
  });

  it("une vente passée, reportée ou annulée (`null`) : donnée non disponible", () => {
    expect(judge("no_visit", { visit: null })).toEqual({
      state: "unknown",
      reason: "Donnée non disponible",
    });
  });

  describe("lu par `visitToPrepare`", () => {
    const NOW = new Date("2026-10-01T08:00:00Z");
    const visitOf = (visit_dates: string[]) =>
      visitToPrepare({ ...EXAMPLE_SALE, visit_dates } as AuctionSale, { now: NOW });

    it("un texte de visite sans jour (« Pas de visite ») n'est pas une visite", () => {
      expect(judge("no_visit", { visit: visitOf(["Pas de visite"]) })).toEqual({
        state: "unknown",
        reason: "Mention de visite sans date à venir confirmée",
      });
    });

    // Limite connue : une visite datée mais niée (« Pas de visite le 12 janvier 2027 ») est encore lue
    // comme une visite à venir par `visitToPrepare`.
    it.todo("une visite niée ou annulée avec un jour n'est pas une visite à venir");

    it("seulement des dates passées : inconnu, jamais contraire", () => {
      expect(judge("no_visit", { visit: visitOf(["2026-09-20 à 14:00"]) }).state).toBe("unknown");
    });

    it("une date en cours de vérification ne compte pas", () => {
      const visit = visitToPrepare(EXAMPLE_SALE as AuctionSale, { now: NOW, dateBlocked: true });
      expect(judge("no_visit", { visit }).state).toBe("unknown");
    });
  });
});

describe("travaux importants ou désordres signalés", () => {
  it("un risque travaux de gravité 5 : contraire, même à côté de travaux légers", () => {
    expect(
      judge("major_works_or_defects", { risks: [risk("travaux", 3), risk("travaux", 5)] }),
    ).toEqual({
      state: "contrary",
      reason: "Travaux importants ou désordres mentionnés",
    });
  });

  it.each([[4], [3], [null]])(
    "des travaux de gravité %s seulement : inconnu, jamais compatible",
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
  it("mentionné par le pipeline : contraire, quelle que soit la gravité", () => {
    expect(judge(key, { risks: [risk(label, 1)] })).toEqual({
      state: "contrary",
      reason: mentioned,
    });
    expect(judge(key, { risks: [risk(` ${label.toUpperCase()} `, null)] })).toEqual({
      state: "contrary",
      reason: mentioned,
    });
  });

  it("rien de mentionné : inconnu, jamais compatible", () => {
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
  it.each(EXCLUDED_POINTS)("%s : inconnu, « Donnée non disponible »", (key) => {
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

  it("un risque sans libellé texte, ou une gravité en texte, ne fait pas « contraire »", () => {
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

  it("aucun état n'est « compatible » pour les points lus dans les risques", () => {
    const corpora: ExcludedPointsSale["risks"][] = [
      undefined,
      null,
      [],
      [risk("travaux", 1), risk("DPE", 1), risk("termites", 3)],
      odd("aucun"),
    ];
    for (const risks of corpora) {
      for (const judgement of judgeExcludedPoints({ ...NOTHING_LOADED, risks }, [
        "major_works_or_defects",
        "easement",
        "asbestos",
      ])) {
        expect(judgement.state).not.toBe("compatible");
      }
    }
  });
});

describe("judgeExcludedPoints", () => {
  const sale: ExcludedPointsSale = {
    occupancyStatus: "rented",
    procedure: { legalFramework: "judicial_partition" },
    visit: { kind: "none" },
    risks: [risk("servitude", 2)],
  };

  it("rend les points cochés dans l'ordre de la liste, sans doublon ni clé inconnue", () => {
    const keys = judgeExcludedPoints(sale, [
      "easement",
      "occupied",
      "easement",
      "inconnu" as ExcludedPoint,
    ]).map((judgement) => judgement.key);
    expect(keys).toEqual(["occupied", "easement"]);
  });

  it("aucun point coché : aucun jugement", () => {
    expect(judgeExcludedPoints(sale, [])).toEqual([]);
  });

  it("juge chaque point sur la même vente", () => {
    expect(judgeExcludedPoints(sale, EXCLUDED_POINTS)).toEqual([
      { key: "occupied", state: "contrary", reason: "Bien loué selon l’annonce" },
      { key: "rented", state: "contrary", reason: "Bien loué selon l’annonce" },
      { key: "judicial_partition", state: "contrary", reason: "Licitation relevée" },
      {
        key: "no_visit",
        state: "unknown",
        reason: "Aucune visite publiée pour l’instant ; une visite peut encore être annoncée",
      },
      { key: "major_works_or_defects", state: "unknown", reason: "Aucune mention relevée" },
      { key: "easement", state: "contrary", reason: "Servitude mentionnée" },
      { key: "asbestos", state: "unknown", reason: "Aucune mention relevée" },
    ]);
  });

  it("la fiche d'exemple, lue par les règles de la fiche", () => {
    const example = EXAMPLE_SALE as AuctionSale;
    const judgements = judgeExcludedPoints(
      {
        occupancyStatus: example.occupancy_status,
        procedure: getSaleProcedure(example),
        visit: visitToPrepare(example, { now: new Date("2026-10-01T08:00:00Z") }),
        risks: example.risks,
      },
      ["judicial_partition", "no_visit"],
    );
    expect(judgements).toEqual([
      {
        key: "judicial_partition",
        state: "unknown",
        reason: "Type de vente relevé : saisie immobilière",
      },
      { key: "no_visit", state: "compatible", reason: "Visite à venir annoncée" },
    ]);
  });
});

describe("excludedPointsSaleOf : la vente telle qu'un écran l'a chargée", () => {
  const sale = {
    ...(EXAMPLE_SALE as AuctionSale),
    occupancy_status: "rented",
    sale_legal_framework: "judicial_partition",
    risks: [{ risk_type: "servitude", risk_label: "servitude", severity: 2, evidence: null }],
  } as AuctionSale;

  it("juge l'occupation, la procédure comme la fiche (sa colonne détaillée d'abord), les risques et la visite donnée", () => {
    const partition = {
      ...sale,
      sale_legal_framework: "judicial_seizure",
      sale_procedure: {
        ...(EXAMPLE_SALE.source_blocks?.sale_procedure as object),
        legal_framework: "judicial_partition",
      },
    } as AuctionSale;
    const judgements = judgeExcludedPoints(
      excludedPointsSaleOf(partition, {
        occupancyBlocked: false,
        visit: { kind: "next", slot: "12 septembre à 14 h" },
      }),
      ["rented", "judicial_partition", "no_visit", "easement"],
    );
    expect(judgements.map(({ key, state }) => [key, state])).toEqual([
      ["rented", "contrary"],
      ["judicial_partition", "contrary"],
      ["no_visit", "compatible"],
      ["easement", "contrary"],
    ]);
  });

  it("occupation en cours de vérification : non lue, « Donnée non disponible »", () => {
    const loaded = excludedPointsSaleOf(sale, { occupancyBlocked: true, visit: undefined });
    expect(judgeExcludedPoints(loaded, ["occupied", "rented"]).map(({ reason }) => reason)).toEqual(
      ["Donnée non disponible", "Donnée non disponible"],
    );
  });

  it("ligne sans risques (lecture complète de la recherche) : « Donnée non disponible », pas « aucune mention »", () => {
    const { risks: _risks, ...withoutRisks } = sale;
    const loaded = excludedPointsSaleOf(withoutRisks as AuctionSale, {
      occupancyBlocked: false,
      visit: undefined,
    });
    expect(judgeExcludedPoints(loaded, ["easement"])).toEqual([
      { key: "easement", state: "unknown", reason: "Donnée non disponible" },
    ]);
  });
});

describe("excludedPointsRead : la donnée que lit chaque point", () => {
  // Une donnée lue par un point change son verdict quand elle passe de « non chargée » à une valeur.
  const changes = (key: ExcludedPoint, loaded: Partial<ExcludedPointsSale>) =>
    judge(key, {}).reason !== judge(key, loaded).reason;

  it.each(EXCLUDED_POINTS)("%s : lit les risques si et seulement si la règle les lit", (key) => {
    expect(excludedPointsRead([key], "risks")).toBe(
      changes(key, { risks: [] }) || changes(key, { risks: [risk("amiante", 5)] }),
    );
  });

  it.each(EXCLUDED_POINTS)("%s : lit l'occupation si et seulement si la règle la lit", (key) => {
    expect(excludedPointsRead([key], "occupancy")).toBe(
      changes(key, { occupancyStatus: "vacant" }),
    );
  });

  it("aucun point : rien n'est lu", () => {
    expect(excludedPointsRead([], "risks")).toBe(false);
  });
});

describe("excludedPointsHides : filtre de la recherche", () => {
  const judgement = (
    key: ExcludedPoint,
    state: ExcludedPointJudgement["state"],
  ): ExcludedPointJudgement => ({ key, state, reason: "" });

  it("masque dès qu'un point est contraire, dans les deux modes", () => {
    const judgements = [judgement("occupied", "compatible"), judgement("easement", "contrary")];
    expect(excludedPointsHides(judgements, "contrary")).toBe(true);
    expect(excludedPointsHides(judgements, "contrary-or-unknown-occupancy")).toBe(true);
  });

  it("rien de contraire : la vente reste, même avec des points inconnus", () => {
    const judgements = [
      judgement("occupied", "unknown"),
      judgement("rented", "unknown"),
      judgement("asbestos", "unknown"),
    ];
    expect(excludedPointsHides(judgements, "contrary")).toBe(false);
  });

  it.each<ExcludedPoint>(["occupied", "rented"])(
    "occupation non précisée (%s) : masquée seulement si la case des inconnus est cochée",
    (key) => {
      expect(excludedPointsHides([judgement(key, "unknown")], "contrary")).toBe(false);
      expect(
        excludedPointsHides([judgement(key, "unknown")], "contrary-or-unknown-occupancy"),
      ).toBe(true);
    },
  );

  it.each<ExcludedPoint>([
    "judicial_partition",
    "no_visit",
    "major_works_or_defects",
    "easement",
    "asbestos",
  ])("%s inconnu : jamais masquée, même case des inconnus cochée", (key) => {
    expect(excludedPointsHides([judgement(key, "unknown")], "contrary-or-unknown-occupancy")).toBe(
      false,
    );
  });

  it("une occupation compatible ne masque jamais", () => {
    expect(
      excludedPointsHides([judgement("occupied", "compatible")], "contrary-or-unknown-occupancy"),
    ).toBe(false);
  });
});

describe("contraryPointsNote : ligne de la carte de résultat", () => {
  it("nomme les points contraires dans l'ordre de la liste", () => {
    const judgements = judgeExcludedPoints(
      {
        occupancyStatus: "occupied",
        procedure: { legalFramework: "judicial_seizure" },
        visit: undefined,
        risks: [risk("servitude")],
      },
      ["easement", "asbestos", "occupied", "judicial_partition"],
    );
    expect(contraryPointsNote(judgements)).toBe("Contraire à vos choix : Bien occupé, Servitude");
  });

  it("rien de contraire : aucune ligne (ni « Compatible », ni « Inconnu »)", () => {
    const judgements = judgeExcludedPoints({ ...NOTHING_LOADED, occupancyStatus: "vacant" }, [
      "occupied",
      "asbestos",
    ]);
    expect(contraryPointsNote(judgements)).toBeNull();
  });
});

describe("libellés", () => {
  it("chaque état est suivi de sa raison", () => {
    expect(
      excludedPointVerdictLabel({ state: "compatible", reason: "Bien libre selon l’annonce" }),
    ).toBe("Compatible avec vos choix : Bien libre selon l’annonce");
    expect(
      excludedPointVerdictLabel({ state: "contrary", reason: "Bien loué selon l’annonce" }),
    ).toBe("Contraire à vos choix : Bien loué selon l’annonce");
    expect(excludedPointVerdictLabel({ state: "unknown", reason: "Donnée non disponible" })).toBe(
      "Inconnu : Donnée non disponible",
    );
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

/** Tous les textes des modules (règles et liste) : chaînes et morceaux de gabarits, lus dans leur source. */
function moduleTexts(): string[] {
  return [
    "excluded-points.ts",
    "excluded-points-list.ts",
    // Interface de la recherche : interrupteur, compteur, rappel et mention de l'export.
    "../components/search/ExcludedPointsSearch.tsx",
  ].flatMap((name) => fileTexts(name));
}

function fileTexts(name: string): string[] {
  const path = join(__dirname, name);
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
  const FORBIDDEN =
    /conseil|recommand|garanti|[àa] [ée]viter|compatible avec vous|id[ée]al|crit[èe]res? [ée]liminatoires?|respect[ée]/i;

  it("lit bien les textes du module", () => {
    expect(moduleTexts()).toEqual(
      expect.arrayContaining([
        "Bien occupé",
        "Travaux importants ou désordres mentionnés",
        "Contraire à vos choix",
        "Masquer les ventes qui ont un de mes points à écarter",
        "Masquer aussi les ventes dont l’occupation n’est pas précisée",
        "Aucune vente masquée",
        " selon vos points à écarter",
        "Filtre incomplet : la recherche compte trop de ventes. Précisez vos critères pour appliquer vos points à écarter.",
        "Nombre de ventes masquées indisponible pour le moment.",
        "Filtre établi d’après ce que nous relevons automatiquement dans l’annonce et les pièces : il peut laisser passer ou masquer une vente à tort. Une vente dont l’annonce ne dit rien sur un point reste affichée.",
        "L’export et les « Repères » portent sur toute la recherche : ils ne tiennent pas compte de vos points à écarter.",
      ]),
    );
  });

  it("aucun libellé ni aucune raison n'emploie un mot écarté", () => {
    expect(moduleTexts().filter((text) => FORBIDDEN.test(text))).toEqual([]);
  });
});
