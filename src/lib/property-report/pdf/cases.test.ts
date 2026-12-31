import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBlockPdf, type PdfBlock, type PdfCell } from "@/lib/block-pdf";
import { formatPrice } from "@/lib/format";
import { pdfBlockLines } from "@/test/pdf-block-lines";
import {
  REPORT_CASE_NAMES,
  REPORT_DATE,
  buildReportCase,
  type ReportCaseName,
} from "@/test/property-report-cases";
import { asRecord } from "@/lib/guards";
import {
  DEVIATION_CHECKPOINT_KEY,
  DEVIATION_CHECKPOINT_LABEL,
} from "@/lib/valuation-checkpoint-label";
import { reportWording } from "../report-wording";
import { analysisForUnknownFees } from "../unknown-fees-reading";
import { reportChecks } from "./checks";
import { reportDocument } from "./document";
import { readReport } from "./reading";

vi.mock("@/lib/sale-market-estimates", () => ({ getStoredSaleMarketContext: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(REPORT_DATE), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

function documentOf(name: ReportCaseName) {
  const { report, plan, regimes, door } = buildReportCase(name);
  return reportDocument(report, plan, regimes, door);
}
const linesOf = (name: ReportCaseName) => pdfBlockLines(documentOf(name).blocks);
/** Les lignes du tableau qui porte ce titre, en-tête compris. */
function tableLines(name: ReportCaseName, title: string): string[] {
  const table = documentOf(name).blocks.find(
    (block) => block.type === "table" && block.title === title,
  );
  return table ? pdfBlockLines([table]).slice(1) : [];
}
function pageCount(name: ReportCaseName, blocks: PdfBlock[]): number {
  const bytes = createBlockPdf({ ...documentOf(name), blocks });
  return Number(/\/Count (\d+)/.exec(Buffer.from(bytes).toString("latin1"))?.[1]);
}

describe("pages", () => {
  it.each(REPORT_CASE_NAMES)(
    "l'essentiel et le dossier tiennent chacun sur une page : %s",
    (name) => {
      const { blocks } = documentOf(name);
      const breaks = blocks.flatMap(({ type }, index) => (type === "pageBreak" ? [index] : []));
      expect(pageCount(name, blocks.slice(0, breaks[0]))).toBe(1);
      expect(pageCount(name, blocks.slice(breaks.at(-1)))).toBe(1);
    },
  );

  it.each(REPORT_CASE_NAMES)(
    "ni valeur vide, ni nombre illisible, ni répétition du mot « indices » : %s",
    (name) => {
      const text = linesOf(name).join("\n");
      expect(text).not.toMatch(/\bnull\b|undefined|NaN|\d+ indices?\b/);
      expect(text).not.toMatch(/réservée?s? à l’offre/);
    },
  );
});

describe("ce qui ne se répète pas", () => {
  it.each(REPORT_CASE_NAMES)("aucun relevé réduit à un nom de pièce ou de point : %s", (name) => {
    const found = tableLines(name, "Ce qu’Immojudis a relevé").map((line) => line.split(" | ")[1]);
    expect(found).not.toContain("Diagnostics techniques");
    expect(found).not.toContain("Diagnostics techniques - exemple fictif");
    expect(found).not.toContain("Occupation à confirmer");
  });

  it.each(["bordeaux", "ancien"] as const)("un seul point par sujet : %s", (name) => {
    const points = tableLines(name, "Points à vérifier dans les pièces").map(
      (line) => line.split(" | ")[1],
    );
    expect(points).toEqual(expect.arrayContaining(["Occupation", "Travaux et état"]));
    expect(points).not.toContain("Occupation à confirmer");
    expect(points).not.toContain("Travaux à chiffrer");
    expect(new Set(points).size).toBe(points.length);
  });

  it("range un risque par son libellé exact, et laisse sa ligne à un libellé inconnu", () => {
    const risk = (label: string) => ({ key: "risk_physical", label, status: "review" });
    const points = (label: string) =>
      reportChecks(
        { legalAttentionAnalysis: { items: [risk(label)] } },
        reportWording({}),
        true,
      ).map((check) => check.subject);
    expect(points("Termites")).toEqual(["Diagnostics"]);
    expect(points("Travaux à chiffrer")).toEqual(["Travaux et état"]);
    expect(points("Travaux de la copropriété")).toEqual(["Travaux de la copropriété"]);
  });

  it("garde une formulation par consigne et un seul report par point", () => {
    const [fees] = reportChecks(
      {
        legalAttentionAnalysis: {
          items: [{ key: "fees_review", label: "Frais", status: "review" }],
        },
        auctionCostAnalysis: {
          nextActions: [
            "Ajouter les frais spécifiques trouvés dans les sources à la simulation de plafond.",
            "Reporter tous les frais spécifiques dans la simulation de plafond.",
            "Reporter les délais de paiement et de surenchère dans le dossier de suivi.",
            "Vérifier le montant, le bénéficiaire et la forme exacte de la garantie.",
          ],
        },
      },
      reportWording({}),
      true,
    );
    expect(fees.actions).toEqual([
      "Vérifier le montant, le bénéficiaire et la forme exacte de la garantie.",
      "Reporter tous les frais spécifiques dans la simulation de plafond.",
    ]);
  });
});

describe("aucun risque ne se perd", () => {
  const risk = (label: string, extra: Record<string, unknown> = {}) => ({
    key: "risk_physical",
    label,
    status: "review",
    priority: "medium",
    action: "Chiffrer ce point.",
    ...extra,
  });
  const checksOf = (...items: unknown[]) =>
    reportChecks({ legalAttentionAnalysis: { items } }, reportWording({}), true);

  it("nomme chaque risque réuni sous un même sujet", () => {
    const reason = "Point détecté dans les sources, à qualifier.";
    const [diagnostics, coproperty] = checksOf(
      risk("amiante", { reason: "Constat joint." }),
      risk("termites", { reason: "Constat joint." }),
      risk("plomb", { reason }),
      risk("copropriété", { reason: "Lots 4 et 7." }),
    );
    expect(diagnostics.findings).toEqual([
      "Amiante, termites : Constat joint.",
      `Plomb : ${reason}`,
    ]);
    expect(coproperty).toMatchObject({ subject: "Copropriété", findings: ["Lots 4 et 7."] });
  });

  it("nomme aussi les risques d'un ancien rapport, qui n'en a gardé que la consigne", () => {
    const [diagnostics, coproperty] = reportChecks(
      {
        legalAttentionPoints: ["amiante", "termites", "copropriété"].map(
          (label) => `${label} : Chiffrer ce point.`,
        ),
      },
      reportWording({}),
      true,
    );
    expect(diagnostics.findings).toEqual(["Amiante, termites."]);
    expect(coproperty.subject).toBe("Copropriété");
  });

  it("garde la ligne et la priorité d'un point dont tout est déjà écrit ailleurs", () => {
    const reason = "Règlement cité au dossier.";
    const found = checksOf(
      risk("servitude", { reason, priority: "low" }),
      risk("copropriété", { reason, priority: "high" }),
    );
    const actions = ["Chiffrer ce point."];
    expect(found).toEqual([
      { subject: "Copropriété", priority: "high", state: "verify", findings: [reason], actions },
      {
        subject: "Cadastre et servitudes",
        priority: "low",
        state: "verify",
        findings: [`Servitude : ${reason}`],
        actions,
      },
    ]);
  });

  it("ne laisse aucune ligne sans consigne", () => {
    const action = "Relire la pièce.";
    const found = checksOf(risk("servitude", { action }), risk("copropriété", { action }));
    expect(found.map(({ actions }) => actions)).toEqual([
      [action],
      ["À vérifier dans les pièces."],
    ]);
  });

  it("garde un constat dont un autre, contraire, reprend les mots", () => {
    const [diagnostics] = checksOf(
      risk("amiante", { reason: "Présence d'amiante." }),
      risk("plomb", { reason: "Absence de présence de plomb et d'amiante." }),
      risk("termites", { reason: "Présence d'amiante. Présence de termites." }),
    );
    expect(diagnostics.findings).toEqual([
      "Absence de présence de plomb et d'amiante.",
      "Présence d'amiante. Présence de termites.",
    ]);
  });

  it("range une conclusion de l'analyse qui est une consigne dans « À faire »", () => {
    const decisionImpact = "Anticiper délai de libération et accès au bien.";
    const [occupation] = reportChecks(
      {
        occupancyAnalysis: { decisionImpact },
        legalAttentionAnalysis: {
          items: [{ key: "occupation_risk", label: "Occupation", reason: decisionImpact }],
        },
      },
      reportWording({}),
      true,
    );
    expect(occupation).toMatchObject({ findings: [], actions: [decisionImpact] });
  });

  it.each([
    "Prévoir une enveloppe de 32 000 euros pour la couverture.",
    "Devis couvreur · 12 000 € à 15 000 €",
  ])("garde l'extrait d'une pièce tel quel : %s", (reason) => {
    const [works] = checksOf(risk("travaux", { reason }));
    expect(works.findings).toEqual([reason]);
  });
});

describe("population", () => {
  it("dit ce qui manque seulement quand le rapport donne une donnée de population", () => {
    expect(linesOf("bordeaux").join("\n")).not.toMatch(/Population/);
    const { report, plan, regimes, door } = buildReportCase("bordeaux");
    const analysis = asRecord(asRecord(report.report_snapshot).analysis);
    analysis.demographicAnalysis = {
      signals: [{ label: "Population", value: "Commune en croissance", status: "documented" }],
      missingData: ["Revenus médians et pouvoir d'achat local", "Composition des ménages"],
    };
    const lines = pdfBlockLines(reportDocument(report, plan, regimes, door).blocks);
    expect(lines.join("\n")).toContain(
      "Non renseignés : revenus médians et pouvoir d'achat local, composition des ménages",
    );
  });
});

describe("un écart volontairement non indiqué", () => {
  function withheldDocument(status: string) {
    const { report, plan, regimes, door } = buildReportCase("bordeaux");
    const analysis = asRecord(asRecord(report.report_snapshot).analysis);
    // Un motif différent : le contrôle garde sa ligne au lieu de céder la place à celle de l'écart.
    asRecord(analysis.opportunity).apparentDiscountNote = "Autre motif d'essai.";
    const audit = asRecord(analysis.valuationAudit);
    const others = (audit.checkpoints as { key: string }[]).filter(
      ({ key }) => key !== DEVIATION_CHECKPOINT_KEY,
    );
    audit.checkpoints = [
      ...others,
      {
        key: DEVIATION_CHECKPOINT_KEY,
        label: DEVIATION_CHECKPOINT_LABEL,
        status,
        withheld: true,
        detail: "Motif d'essai.",
        action: "",
      },
    ];
    audit.riskFlags = status === "risk" ? [DEVIATION_CHECKPOINT_LABEL] : [];
    return reportDocument(report, plan, regimes, door);
  }

  it("donne le même fichier quel que soit l'état enregistré", () => {
    const [ok, watch, risk] = ["ok", "watch", "risk"].map(withheldDocument);
    const table = ok.blocks.find(
      (block) => block.type === "table" && block.title === "Contrôles de l’estimation",
    );
    const lines = pdfBlockLines(table ? [table] : []);
    expect(lines.filter((line) => line.includes("Motif d'essai."))).toEqual([
      expect.stringMatching(/^Non indiqué \| /),
    ]);
    expect(lines.join("\n")).not.toMatch(/Risque|À vérifier|Trouvé|Manquant/);
    const bytes = Buffer.from(createBlockPdf(ok));
    expect(bytes.equals(createBlockPdf(watch))).toBe(true);
    expect(bytes.equals(createBlockPdf(risk))).toBe(true);
  });
});

describe("ce que coûte l'achat", () => {
  const TITLE = "Ce que coûte l’achat";

  it("met les montants enregistrés face à face, et dit ce qui n'est pas compté", () => {
    const lines = tableLines("bordeaux", TITLE);
    expect(lines[0]).toBe(" | À la mise à prix | À l’enchère plafond");
    expect(lines).toContain("Travaux | non comptés | non comptés");
    expect(lines).toContain(`Libération du bien | non comptée | ${formatPrice(3_000)}`);
    expect(lines.at(-1)).toBe(
      `Total des postes comptés | ${formatPrice(110_200)} | ${formatPrice(206_488)}`,
    );
  });

  it("Bordeaux : chaque montant à sa ligne et dans sa colonne", () => {
    const euro = (...amounts: number[]) => amounts.map(formatPrice).join(" | ");
    expect(tableLines("bordeaux", "Le calcul")).toEqual([
      "Étape | Montant",
      `Valeur estimée du bien | ${euro(230_000)}`,
      `Marge de sécurité | -\u00a0${euro(23_000)}`,
      `Budget total maximal | ${euro(207_000)}`,
      `Libération du bien | -\u00a0${euro(3_000)}`,
      `Portage pendant 12 mois | -\u00a0${euro(9_961)}`,
      `Frais de la vente | -\u00a0${euro(21_527)}`,
      `Enchère plafond (simulation) | ${euro(172_000)}`,
    ]);
    expect(tableLines("bordeaux", TITLE)).toEqual([
      " | À la mise à prix | À l’enchère plafond",
      `Prix | ${euro(95_000, 172_000)}`,
      `Frais de la vente | ${euro(15_200, 21_527)}`,
      "Travaux | non comptés | non comptés",
      `Libération du bien | non comptée | ${euro(3_000)}`,
      `Portage | non compté | ${euro(9_961)}`,
      `Total des postes comptés | ${euro(110_200, 206_488)}`,
    ]);
    expect(linesOf("bordeaux").slice(2, 5)).toEqual([
      `Enchère plafond (simulation): ${euro(172_000)}`,
      `Mise à prix: ${euro(95_000)}`,
      `Budget total maximal (simulation): ${euro(207_000)}`,
    ]);
  });

  it.each(REPORT_CASE_NAMES)("le total au plafond ne dépasse jamais le budget : %s", (name) => {
    const { blocks } = documentOf(name);
    const table = blocks.find((block) => block.type === "table" && block.title === TITLE);
    if (table?.type !== "table" || !table.columns.at(-1)?.header.includes("plafond")) return;
    const cell = (value: PdfCell | undefined) =>
      Number(String(typeof value === "string" ? value : value?.text).replace(/\D/g, ""));
    const budget = blocks.flatMap((block) => (block.type === "figure" ? block.asides : []))[1];
    expect(cell(table.total?.at(-1))).toBe(
      table.rows.reduce((sum, row) => sum + cell(row.at(-1)), 0),
    );
    expect(cell(table.total?.at(-1))).toBeLessThanOrEqual(cell(budget.amount));
  });

  it("écarte une colonne dont le total enregistré ne se retrouve pas, sans perdre ses montants", () => {
    const { report, plan, regimes, door } = buildReportCase("bordeaux");
    const analysis = asRecord(asRecord(report.report_snapshot).analysis);
    const costs = asRecord(asRecord(analysis.opportunity).acquisitionCosts);
    costs.totalCost = 150_000;
    const lines = pdfBlockLines(reportDocument(report, plan, regimes, door).blocks);
    expect(lines).toContain(" | À l’enchère plafond");
    expect(lines).toContain(`Coût complet à la mise à prix: ${formatPrice(150_000)}`);
    expect(lines).toContain(`Frais estimés hors travaux, à la mise à prix: ${formatPrice(15_200)}`);
  });

  it("n'écrit pas en première page un budget sans plafond, nul ou négatif", () => {
    for (const change of [{ available: false }, { targetTotalCost: 0 }, { targetTotalCost: -5 }]) {
      const { report, plan, regimes, door } = buildReportCase("bordeaux");
      Object.assign(asRecord(report.ceiling_snapshot), change);
      const lines = pdfBlockLines(reportDocument(report, plan, regimes, door).blocks);
      expect(lines.join("\n")).not.toContain("Budget total maximal (simulation)");
    }
  });

  it.each(REPORT_CASE_NAMES)("ne présente jamais le budget comme un coût : %s", (name) => {
    const text = linesOf(name).join("\n");
    expect(text).not.toMatch(/coût total maximal/i);
  });

  it.each(["avec", "sans"])("relit l'ancien nom du budget, étapes %s clé", (keys) => {
    const { report, plan, regimes, door } = buildReportCase("bordeaux");
    const ceiling = asRecord(report.ceiling_snapshot);
    ceiling.steps = (ceiling.steps as Record<string, unknown>[]).map(({ key, ...step }) => ({
      ...step,
      ...(keys === "avec" ? { key } : {}),
      label: key === "budget" ? "Coût total maximal" : step.label,
    }));
    const text = pdfBlockLines(reportDocument(report, plan, regimes, door).blocks).join("\n");
    expect(text).toContain(`Budget total maximal | ${formatPrice(207_000)}`);
    expect(text).not.toContain("Coût total maximal");
  });

  it("n'appelle pas « frais » la garantie, seule ou avec des frais", () => {
    const guarantee = { key: "consignation", label: "Garantie à déposer", amount: 19_000 };
    const fees = { key: "negotiation", label: "Honoraires de négociation", amount: null };
    const reserve = (estimatedFees: unknown[]) => {
      const { report, plan, regimes, door } = buildReportCase("bougie");
      Object.assign(asRecord(report.ceiling_snapshot), { estimatedFees });
      return pdfBlockLines(reportDocument(report, plan, regimes, door).blocks).filter((line) =>
        line.includes("estimés, à confirmer"),
      );
    };
    expect(reserve([guarantee])).toEqual(["Montants estimés, à confirmer : Garantie à déposer."]);
    expect(reserve([guarantee, fees])).toEqual([
      "Montants estimés, à confirmer : Garantie à déposer, Honoraires de négociation.",
    ]);
    expect(reserve([fees])).toEqual(["Frais estimés, à confirmer : Honoraires de négociation."]);
    expect(reserve([])).toEqual([]);
  });

  it("ne cite pas les familles de services, et garde le reste du relevé", () => {
    const { report, plan, regimes, door } = buildReportCase("bordeaux");
    const analysis = asRecord(asRecord(report.report_snapshot).analysis);
    analysis.nearbyServices = {
      available: true,
      categories: [{ key: "administration", label: "Services publics", status: "mentioned" }],
    };
    analysis.neighborhoodAnalysis = {
      available: true,
      signals: [{ kind: "source", detail: "Quartier calme, proche des commerces." }],
    };
    const text = pdfBlockLines(reportDocument(report, plan, regimes, door).blocks).join("\n");
    expect(text).not.toMatch(/Services cités|Services publics/);
    expect(text).toContain("Quartier | Quartier calme, proche des commerces.");
  });

  it("explique l'écart entre le budget et l'addition au plafond", () => {
    expect(linesOf("bordeaux").join("\n")).toMatch(
      /Budget total maximal : 207\s000\s€\. Les montants .* car l’enchère plafond est arrondie aux 500\s€ inférieurs\./,
    );
  });

  it.each([
    ["sans montant", null],
    ["trop bas pour être un arrondi", -100],
  ])("n'additionne pas au plafond un poste %s, et le dit", (_label, amount) => {
    const { report, plan, regimes, door } = buildReportCase("bordeaux");
    const steps = asRecord(report.ceiling_snapshot).steps as Record<string, unknown>[];
    asRecord(steps.find(({ key }) => key === "carrying")).amount = amount;
    const text = pdfBlockLines(reportDocument(report, plan, regimes, door).blocks).join("\n");
    expect(text).toContain(
      "Le total au plafond n’est pas affiché : le détail enregistré est incomplet.",
    );
    expect(text).not.toMatch(/À l’enchère plafond|un peu (?:moins|plus)/);
  });

  it("n'a pas de colonne au plafond quand les étapes enregistrées n'ont pas de clé", () => {
    const lines = tableLines("ancien", TITLE);
    expect(lines[0]).toBe(" | À la mise à prix");
  });

  it("compte les travaux d'un scénario personnel des deux côtés", () => {
    expect(tableLines("scenario-personnel", TITLE)).toContain(
      `Travaux | ${formatPrice(30_000)} | ${formatPrice(30_000)}`,
    );
  });

  it("parle d'offre pour une vente par offres", () => {
    expect(tableLines("offres", TITLE)[0]).toBe(
      " | À la première offre possible | À l’offre plafond",
    );
  });

  it("ne dit la garantie lue dans l'annonce que si elle l'a été", () => {
    expect(linesOf("bordeaux").join("\n")).toContain("Garantie lue dans l’annonce.");
    expect(linesOf("offres").join("\n")).not.toContain("Garantie lue dans l’annonce.");
  });
});

describe("première page", () => {
  const urgentLines = (lines: string[]) =>
    lines
      .slice(lines.indexOf("À régler d’abord") + 1, lines.indexOf("[saut de page]"))
      .filter((line) => line.startsWith("- "));

  it.each(REPORT_CASE_NAMES)(
    "six points prioritaires au plus, le reste est compté : %s",
    (name) => {
      const lines = linesOf(name);
      const urgent = urgentLines(lines);
      const more = urgent.filter((line) => /^- et \d+ autres? points? dans « /.test(line));
      expect(urgent.length - more.length).toBeLessThanOrEqual(6);
      if (more.length) expect(urgent).toHaveLength(7);
    },
  );

  it("droit partiel : les droits vendus d'abord, jamais un prix au m² à saisir", () => {
    const lines = linesOf("droit-partiel");
    expect(urgentLines(lines)[0]).toBe(
      "- Droits vendus : vérifier dans les pièces de la vente quels droits sont vendus (nue-propriété, usufruit ou quote-part).",
    );
    expect(lines.join("\n")).not.toMatch(/saisir votre prix/i);
  });

  it("dit que le DPE vient de l'adresse", () => {
    const { report, plan, regimes, door } = buildReportCase("bordeaux");
    const analysis = asRecord(asRecord(report.report_snapshot).analysis);
    Object.assign(asRecord(analysis.dpe), { source: "ademe", class: "C", notice: "Réserve." });
    const lines = pdfBlockLines(reportDocument(report, plan, regimes, door).blocks);
    expect(lines).toContain("Classe DPE: C. Réserve.");
  });
});

describe("dossier de financement", () => {
  const dossierOf = (name: ReportCaseName) => {
    const lines = linesOf(name);
    return lines.slice(lines.lastIndexOf("[saut de page]")).join("\n");
  };

  it("dit de qui viennent les hypothèses du plafond", () => {
    expect(dossierOf("scenario-personnel")).toContain(
      "(simulation avec les hypothèses de l’acheteur, pas un budget validé)",
    );
    expect(dossierOf("bordeaux")).toContain("(hypothèses d’Immojudis, pas un budget validé)");
  });

  it("dit que les travaux ne sont pas déduits, sauf quand ils le sont", () => {
    expect(dossierOf("bordeaux")).toContain("Travaux non déduits du plafond");
    expect(dossierOf("scenario-personnel")).not.toContain("Travaux non déduits du plafond");
  });
});

describe("sources", () => {
  it("nomme l'annonce derrière la surface, sans lien pour une vente débloquée", () => {
    const { report, plan, regimes } = buildReportCase("bordeaux");
    const listing = "https://annonces.example/vente-1";
    const { entries } = asRecord(asRecord(report.report_snapshot).sourceTraceability);
    for (const entry of (entries as unknown[]).map(asRecord)) {
      if (["surface_evidence", "judicial_listing"].includes(String(entry.kind)))
        entry.url = listing;
    }
    const lines = (door: "plan" | "unlock") =>
      pdfBlockLines(reportDocument(report, plan, regimes, door).blocks);
    const subscriber = lines("plan");
    const surface = subscriber.findIndex((line) => line.startsWith("Surface retenue"));
    expect(subscriber.slice(surface, surface + 2).join(" ")).toContain("Ouvrir l’annonce");
    expect(lines("unlock").join("\n")).not.toMatch(/Ouvrir l’annonce|annonces\.example/);
  });

  it.each(REPORT_CASE_NAMES)("aucune adresse de pièce en clair : %s", (name) => {
    expect(linesOf(name).join("\n")).not.toContain("https://immojudis.com/annonce-exemple#");
  });
});

const WITHOUT_FEE_REGIME = [
  "notaire-sans-mode",
  "notaire-sans-mode-ancien",
  "notaire-sans-mode-occupe",
  "notaire-sans-mode-fragile",
  "licitation-notaire",
  "domaniale",
] as const;

describe("vente sans régime de frais", () => {
  it.each(WITHOUT_FEE_REGIME)("ni frais, ni coût, ni rendement, et la raison : %s", (name) => {
    const lines = linesOf(name);
    const text = lines.join("\n");
    expect(lines).toContain(
      "Frais et rendement: Non calculés (frais inconnus pour ce type de vente)",
    );
    expect(lines).toContain("Frais: à lire dans l’annonce et le cahier des conditions de vente");
    expect(text).not.toMatch(
      /Ce que coûte l’achat|Frais simulés|Frais de la vente|Frais estimés|Coût complet|Rendement (?:brut|net|et)|Score de rentabilité|Reste mensuel|frais de poursuite, honoraires/,
    );
  });

  it.each(WITHOUT_FEE_REGIME)("aucun point « Enchère plafond » à compléter : %s", (name) => {
    const text = linesOf(name).join("\n");
    expect(text).toContain("Pas d’enchère plafond pour ce type de vente.");
    expect(text).not.toMatch(/Enchère plafond :|pour calculer le plafond|Plafond indisponible/);
  });

  it.each(WITHOUT_FEE_REGIME)("aucune consigne ne renvoie au plafond : %s", (name) => {
    const lines = linesOf(name);
    const text = lines.join("\n");
    expect(text).toContain("Noter tous les frais annoncés.");
    expect(text).toContain("Ajouter une enveloppe travaux à votre budget");
    expect(text).not.toMatch(/simulation de plafond|simulation doit|calcul d’enchère plafond/);
    expect(text).not.toMatch(/(?:dans|au|avec|fixer|figer) (?:le |l’enchère )?plafond/);
    const { report, plan, regimes, door } = buildReportCase(name);
    expect(JSON.stringify(readReport(report, plan, regimes, door).analysis)).not.toMatch(
      /plafond/i,
    );
    const dossier = lines.slice(lines.indexOf("Chiffres du dossier"));
    expect(dossier.join("\n")).not.toMatch(/plafond/i);
  });

  it("n'enregistre aucune consigne qui renvoie au plafond", () => {
    const { report } = buildReportCase("notaire-sans-mode");
    const saved = JSON.stringify(asRecord(report.report_snapshot).analysis);
    expect(saved).not.toMatch(/plafond/i);
    expect(saved).toContain("Frais particuliers : Noter tous les frais annoncés.");
  });

  it("garde le prix de départ, la valeur, l'écart et les travaux", () => {
    const text = linesOf("notaire-sans-mode").join("\n");
    expect(text).toContain(formatPrice(160_000));
    expect(text).toContain("Valeur médiane estimée: ");
    expect(text).toMatch(/\d+ % sous la valeur estimée/);
    expect(text).toContain("Travaux: Budget indicatif : ");
  });

  it("un rapport déjà enregistré se lit comme un rapport neuf", () => {
    expect(linesOf("notaire-sans-mode-ancien")).toEqual(linesOf("notaire-sans-mode"));
  });

  it("n'enregistre plus de frais, et compte la préparation sans le plafond", () => {
    const { report } = buildReportCase("notaire-sans-mode");
    const analysis = asRecord(asRecord(report.report_snapshot).analysis);
    const opportunity = asRecord(analysis.opportunity);
    expect(asRecord(report.ceiling_snapshot).acquisition).toBeNull();
    expect(opportunity).toMatchObject({
      grossYieldPct: null,
      rentabilityScore: { score: null, reason: "frais inconnus pour ce type de vente" },
      acquisitionCosts: {
        price: 160_000,
        acquisitionFeesTotal: null,
        totalCost: null,
        totalCostPerM2: null,
      },
    });
    expect(opportunity.summary).not.toMatch(/plafond|rendement/);
    expect(analysis.auctionCostAnalysis).toMatchObject({
      estimatedFeesEur: null,
      emolumentsTtcEur: null,
      summary: "Frais et garantie à confirmer.",
    });
    const preparation = asRecord(analysis.audienceReadinessAnalysis);
    const checklist = preparation.checklist as { key: string; status: string }[];
    expect(checklist.map(({ key }) => key)).not.toContain("bid_ceiling");
    expect(preparation).toMatchObject({
      totalCount: checklist.length,
      doneCount: checklist.filter(({ status }) => status === "done").length,
    });
  });

  it("ancien rapport : le résumé enregistré perd son rendement et son plafond", () => {
    const { report } = buildReportCase("notaire-sans-mode-ancien");
    const summaryOf = (summary: string) =>
      asRecord(
        analysisForUnknownFees({ opportunity: { summary } }, asRecord(report.ceiling_snapshot))
          .opportunity,
      ).summary;
    expect(
      summaryOf(
        "score 78/100 · mise à prix 30 % sous la valeur · rendement brut estimé 6,3 % · plafond à compléter",
      ),
    ).toBe("score 78/100 · mise à prix 30 % sous la valeur");
    expect(summaryOf("rendement brut estimé 6,3 % · plafond non calculé (droit partiel)")).toBe(
      "Données à compléter avant décision.",
    );
  });

  it("ancien rapport : un point prioritaire sans consigne n'empêche pas la lecture", () => {
    const { report, plan, regimes, door } = buildReportCase("notaire-sans-mode-ancien");
    const preparation = asRecord(
      asRecord(asRecord(report.report_snapshot).analysis).audienceReadinessAnalysis,
    );
    const open = { status: "to_do", priority: "high" };
    preparation.checklist = [
      { ...open, key: "bid_ceiling", label: "Enchère plafond" },
      { ...open, key: "consignation", label: "Garantie" },
      { ...open, key: "occupation", label: "Occupation", action: 12 },
      { ...open, key: "visits", label: "Visite", action: "Demander une visite." },
    ];
    expect(
      readReport(report, plan, regimes, door).analysis.audienceReadinessAnalysis,
    ).toMatchObject({
      totalCount: 3,
      highPriorityOpenCount: 3,
      nextActions: ["Demander une visite."],
    });
  });

  it("cession de l'État : ni mot du tribunal, ni notaire", () => {
    const lines = linesOf("domaniale");
    const text = lines.slice(0, lines.lastIndexOf("[saut de page]")).join("\n");
    expect(text).not.toMatch(
      /d'audience|l'audience|avant audience|adjudicataire|frais taxés|Procédure|Tribunal|votre notaire ou|le notaire/,
    );
    const dossier = lines.slice(lines.indexOf("Dossier de financement")).join("\n");
    expect(dossier).toContain("Lieu de la vente: ");
    expect(dossier).toContain("accord avant toute offre ou enchère");
    expect(dossier).toContain("Garantie à remettre avec votre offre ou avant les enchères");
    expect(lines.join("\n")).not.toMatch(
      /avant (?:la vente|enchère|toute enchère)|le jour de la vente/,
    );
    expect(documentOf("domaniale").footer).toMatch(/avant toute offre ou enchère\.$/);
  });

  it("reconnaît un rapport sans clé `regime` à la raison de son plafond", () => {
    const { report, plan, regimes, door } = buildReportCase("notaire-sans-mode-ancien");
    delete asRecord(report.ceiling_snapshot).regime;
    const text = pdfBlockLines(reportDocument(report, plan, regimes, door).blocks).join("\n");
    expect(text).toContain("Frais et rendement: Non calculés");
  });

  it("garde les frais d'un ancien rapport sans clé `regime`, et ceux d'un régime fermé depuis", () => {
    for (const name of ["ancien", "regime-ferme"] as const) {
      const text = linesOf(name).join("\n");
      expect(text).toContain("Ce que coûte l’achat");
      expect(text).not.toContain("frais inconnus");
    }
  });
});

describe("cas particuliers", () => {
  it.each(["offres", "bougie", "notaire-sans-mode", "licitation-notaire"] as const)(
    "vente chez le notaire, sans mot du tribunal : %s",
    (name) => {
      const lines = linesOf(name);
      const text = lines.slice(0, lines.lastIndexOf("[saut de page]")).join("\n");
      expect(text).not.toMatch(
        /d'audience|l'audience|avant audience|adjudicataire|frais taxés|Procédure|Tribunal/,
      );
      if (name === "offres")
        expect(text).not.toMatch(/surenchère|ench[eè]re plafond|avant enchère/i);
    },
  );

  it("régime de frais fermé : le motif, sans montant ni point « plafond calculable »", () => {
    const text = linesOf("regime-ferme").join("\n");
    expect(text).toContain("Plafond momentanément indisponible.");
    expect(text).not.toMatch(/Plafond calculable|Tester le plafond|Budget total maximal/);
  });

  it("droit partiel : le motif au plafond et à la valeur, et pourquoi la médiane ne sert pas", () => {
    const text = linesOf("droit-partiel").join("\n");
    expect(text).toMatch(/Montant non calculé : l’annonce mentionne/);
    expect(text).toMatch(/Valeur estimée: Non calculée \(l’annonce mentionne/);
    expect(text).toContain("elle ne sert pas de base au plafond");
    expect(text).not.toContain("Ventes comparées:");
  });

  it("plafond sous la mise à prix : dit sous le montant", () => {
    expect(linesOf("plafond-sous-mise-a-prix").slice(0, 12)).toContain(
      reportWording(null).belowStartSentence,
    );
  });

  it("audience passée : dit à la date", () => {
    expect(linesOf("audience-passee").find((line) => line.startsWith("Date de vente:"))).toContain(
      "Cette date était passée quand ce rapport a été établi.",
    );
    expect(linesOf("bordeaux").join("\n")).not.toContain("Cette date était passée");
  });

  it("vente débloquée : toutes les sections, sans score", () => {
    const text = linesOf("debloquee").join("\n");
    expect(text).toContain("Ventes voisines retenues");
    expect(text).not.toContain("Score du dossier");
  });

  it("bien libre : l'écart avec le marché et les biens comparables en vente", () => {
    const text = linesOf("libre").join("\n");
    expect(text).toMatch(
      /Écart entre la mise à prix et la valeur estimée: \d+ % sous la valeur estimée/,
    );
    expect(tableLines("libre", "Biens comparables en vente")).toHaveLength(3);
  });

  it("rapport presque vide : pas de titre sans contenu", () => {
    const { blocks } = documentOf("vide");
    const titles = ["documentTitle", "pageTitle", "heading"];
    const empty = blocks.filter(
      ({ type }, index) => type === "pageTitle" && blocks[index + 1]?.type === "pageTitle",
    );
    expect(empty).toEqual([]);
    expect(titles).not.toContain(blocks.at(-1)?.type);
  });
});

describe("fusion des points à vérifier", () => {
  const checks = (analysis: Record<string, unknown>, ceilingAvailable = true) =>
    reportChecks(analysis, reportWording(null), ceilingAvailable);
  const preparation = (...checklist: unknown[]) => ({ audienceReadinessAnalysis: { checklist } });

  it("réunit un sujet : l'état le plus défavorable, la priorité la plus haute, chaque phrase une fois", () => {
    const [check, ...others] = checks({
      ...preparation({
        key: "conditions",
        status: "done",
        priority: "low",
        detail: "Pièce repérée.",
        action: "Relire frais et surenchère.",
      }),
      legalAttentionAnalysis: {
        items: [
          {
            key: "conditions_missing",
            status: "missing",
            priority: "high",
            reason: "Cahier absent.",
            action: "Relire clauses, frais et surenchère.",
          },
        ],
      },
    });
    expect(others).toEqual([]);
    expect(check).toEqual({
      subject: "Cahier des conditions",
      state: "missing",
      priority: "high",
      findings: ["Cahier absent.", "Pièce repérée."],
      actions: ["Relire clauses, frais et surenchère."],
    });
  });

  it("garde la ligne d'un point sans clé connue, et place les points trouvés en dernier", () => {
    const found = checks(
      preparation(
        { key: "visits", status: "done", priority: "high", detail: "Visite datée." },
        { label: "Point ancien", status: "to_do", priority: "low", detail: "À revoir." },
      ),
    );
    expect(found.map(({ subject }) => subject)).toEqual(["Point ancien", "Visite"]);
  });

  it("garde les pièces manquantes et n'imprime pas le résumé des points juridiques", () => {
    const found = checks({
      ...preparation({ key: "legal_review", status: "watch", detail: "7 points de revue." }),
      legalAttentionAnalysis: {
        missingDocuments: ["PV descriptif", "Plan cadastral"],
        nextActions: ["Récupérer ou confirmer : PV descriptif.", "Appeler le greffe."],
      },
    });
    expect(found.map(({ actions }) => actions)).toEqual([
      ["Récupérer ou confirmer : PV descriptif, plan cadastral."],
      ["Appeler le greffe."],
    ]);
  });

  it("relit les seuls points d'attention d'un ancien rapport", () => {
    expect(checks({ legalAttentionPoints: ["Frais : relire : tout."] })).toEqual([
      {
        subject: "Frais",
        state: "verify",
        priority: "medium",
        findings: [],
        actions: ["relire : tout."],
      },
    ]);
  });
});
