import { describe, expect, it } from "vitest";
import type { Json } from "@/integrations/supabase/types";
import { formatPrice } from "@/lib/format";
import { asRecord } from "@/lib/guards";
import { describeMarketGap } from "@/lib/market-gap";
import { createBlockPdf } from "../../block-pdf";
import { buildPlanEntitlements } from "../entitlements";
import { reportPdfLines } from "@/test/pdf-block-lines";
import { reportDocument } from "./document";
import { reportWording } from "../report-wording";
import { reportPdfIdentity } from "../serialization";
import {
  buildReportRentalScenario,
  computeReportRentalScenario,
  type ReportRentalScenarioDraft,
} from "../../report-simulation";
import type { SavedReportRow } from "../saved-report";

function reportWithRentalScenario(
  draft: ReportRentalScenarioDraft = {
    monthlyRent: "700",
    vacancyRatePct: "5",
    annualNonRecoverableCharges: "1200",
    annualPropertyTax: "1800",
    annualLandlordInsurance: "240",
  },
): SavedReportRow {
  const inputs = buildReportRentalScenario({
    draft,
    acquisitionCost: 77_720,
    monthlyDebtService: 430,
  });
  if (!inputs) throw new Error("Test scenario should be valid");

  return {
    id: "report-rental",
    user_id: "user-rental",
    sale_id: "sale-rental",
    report_kind: "opportunity",
    export_count: 0,
    last_exported_at: null,
    report_snapshot: {
      generatedAt: "2026-10-02T10:00:00.000Z",
      sale: {
        title: "Maison test",
        city: "Bordeaux",
        department: "33",
        startingPrice: 92_000,
      },
      analysis: {
        valueEstimate: null,
        opportunity: {
          grossYieldPct: 12,
          score: 70,
          label: "À analyser",
        },
      },
      sourceTraceability: {
        entries: [],
        limitations: [],
        complianceNotice: "Notice test",
      },
    } as Json,
    market_snapshot: {} as Json,
    environmental_snapshot: null,
    ceiling_snapshot: {
      available: true,
      maxBid: 80_000,
      personalRentalScenario: {
        inputs,
        result: computeReportRentalScenario(inputs).result,
      },
    } as Json,
    share_enabled: false,
    shared_at: null,
    share_expires_at: null,
    share_view_count: 0,
    created_at: "2026-10-02T10:00:00.000Z",
    updated_at: "2026-10-02T10:00:00.000Z",
  };
}

describe("property report rent source", () => {
  const withRentReference = (reference: unknown) => {
    const report = reportWithRentalScenario();
    const snapshot = report.report_snapshot as {
      analysis: { opportunity: Record<string, unknown> };
    };
    report.report_snapshot = {
      ...snapshot,
      analysis: { opportunity: { ...snapshot.analysis.opportunity, rentReference: reference } },
    } as Json;
    // Without a personal scenario the yield shown is the one built on the reference rent.
    report.ceiling_snapshot = { available: true, maxBid: 80_000 } as Json;
    return reportPdfLines(report, buildPlanEntitlements("analyse"));
  };

  it("credits the ANIL rent map, with its edition and the source link, next to the yield", () => {
    const lines = withRentReference({
      source: "anil_commune",
      vintage: 2025,
      sourceUpdatedOn: "2025-12-11",
    });
    const yieldIndex = lines.findIndex((line) => line.startsWith("Rendement brut potentiel"));

    expect(yieldIndex).toBeGreaterThan(-1);
    expect(lines[yieldIndex + 1]).toContain(
      "Estimations ANIL, à partir des données du Groupe SeLoger et de leboncoin.",
    );
    expect(lines[yieldIndex + 1]).toContain("mise à jour du 11 décembre 2025");
    expect(lines[yieldIndex + 2]).toBe(
      "https://www.data.gouv.fr/datasets/693aa2feed1bf4da603faa49",
    );
  });

  it("does not call a charges-included yield « net »", () => {
    const text = withRentReference({
      source: "anil_commune",
      vintage: 2025,
      sourceUpdatedOn: "2025-12-11",
    }).join("\n");

    expect(text).toContain("Rendement brut potentiel, charges comprises:");
    expect(text).not.toMatch(/Rendement net/);
  });

  it("keeps the usual wording for a report built on the department rent", () => {
    const text = withRentReference(null).join("\n");

    expect(text).toContain("Rendement brut potentiel:");
    expect(text).not.toContain("charges comprises");
  });

  it("adds no credit for a report built on the department rent or an older report", () => {
    expect(withRentReference(null).join("\n")).not.toContain("ANIL");
    expect(withRentReference(undefined).join("\n")).not.toContain("ANIL");
  });
});

describe("property report rental PDF", () => {
  it("writes « Offre plafond (simulation) » with the seller mention and the estimated fees for a sale by offers", () => {
    const report = reportWithRentalScenario();
    report.ceiling_snapshot = {
      available: true,
      maxBid: 80_000,
      regime: "notary_online",
      label: "Offre plafond (simulation)",
      scopeNote: "Hors débours et formalités du notaire.",
      reserveNotice:
        "Le vendeur n’est pas tenu de retenir la meilleure offre ; prix de réserve inconnu.",
      estimatedFees: [{ key: "negotiation", label: "Honoraires de négociation", amount: null }],
      steps: [],
    } as Json;
    const lines = reportPdfLines(report, buildPlanEntitlements("analyse"));

    expect(lines.some((line) => line.startsWith("Offre plafond (simulation): 80"))).toBe(true);
    expect(lines).toContain("Hors débours et formalités du notaire.");
    expect(lines).toContain(
      "Le vendeur n’est pas tenu de retenir la meilleure offre ; prix de réserve inconnu.",
    );
    expect(lines).toContain("Frais estimés, à confirmer : Honoraires de négociation.");
    expect(lines.join("\n")).not.toContain("Enchère plafond");
  });

  it("uses the wording of a sale by offers: first offer, no auction, no court fees", () => {
    const report = reportWithRentalScenario();
    const snapshot = report.report_snapshot as { sale: Record<string, unknown> };
    report.report_snapshot = {
      ...snapshot,
      sale: { ...snapshot.sale, startingPrice: 150_000 },
      analysis: {
        opportunity: { acquisitionCosts: { acquisitionFeesTotal: 12_000 } },
      },
    } as Json;
    report.ceiling_snapshot = {
      available: true,
      maxBid: 120_000,
      regime: "notary_online",
      label: "Offre plafond (simulation)",
      estimatedFees: [],
      steps: [],
    } as Json;
    const lines = reportPdfLines(report, buildPlanEntitlements("analyse"));
    const text = lines.join("\n");

    expect(lines.some((line) => line.startsWith("Première offre possible: 150"))).toBe(true);
    expect(lines).toContain("Frais et coût à la première offre possible: Non calculés");
    expect(lines).toContain(
      "Plafond inférieur à la première offre possible : ce scénario ne permet pas de faire une offre.",
    );
    expect(text).toContain("honoraires de négociation et frais de publicité selon l’annonce");
    expect(text).not.toMatch(/Mise à prix:|Frais adjudication|avant enchère|d’enchérir/);
    expect(text).not.toMatch(/frais de poursuite|honoraires d’avocat/);
    expect(text).toContain("Relire les pièces officielles avant toute offre.");
  });

  it("names neither the court nor the hearing in a report on a sale by offers", () => {
    const report = reportWithRentalScenario();
    report.ceiling_snapshot = {
      available: true,
      maxBid: 120_000,
      regime: "notary_online",
      label: "Offre plafond (simulation)",
      estimatedFees: [],
      steps: [],
    } as Json;
    const lines = reportPdfLines(report, buildPlanEntitlements("analyse"));
    expect(lines.some((line) => line.startsWith("Lieu de la vente: "))).toBe(true);
    expect(lines.some((line) => line.startsWith("Tribunal: "))).toBe(false);
    expect(lines.join("\n")).not.toMatch(/audience/i);
    // Footer of the exported PDF: « offre », not « enchère ».
    expect(reportWording("notary_online").footerSentence).toBe(
      "Immojudis - rapport indicatif. Vérifiez les pièces officielles avec votre avocat ou votre notaire avant toute offre.",
    );
  });

  it("keeps the court wording for a tribunal report and for a report saved before the regimes", () => {
    const before = reportWithRentalScenario();
    before.report_snapshot = {
      ...(before.report_snapshot as Record<string, unknown>),
      analysis: { opportunity: { acquisitionCosts: { acquisitionFeesTotal: 12_000 } } },
    } as Json;
    const lines = reportPdfLines(before, buildPlanEntitlements("analyse"));
    expect(lines.some((line) => line.startsWith("Mise à prix: "))).toBe(true);
    expect(lines).toContain("Relire les pièces officielles avant toute enchère.");
    expect(lines.join("\n")).toContain("frais de poursuite, honoraires d’avocat");
  });

  it("masks the ceiling of a report whose fee regime has been switched off", () => {
    const report = reportWithRentalScenario();
    const snapshot = report.report_snapshot as { analysis: Record<string, unknown> };
    report.report_snapshot = {
      ...snapshot,
      analysis: {
        ...snapshot.analysis,
        opportunity: {
          bidCeiling: { available: true, maxBid: 123_000, marginTotal: 4_000 },
        },
      },
    } as Json;
    report.ceiling_snapshot = {
      available: true,
      maxBid: 123_000,
      targetTotalCost: 150_000,
      regime: "notary_online",
      label: "Offre plafond (simulation)",
      reserveNotice: "Le vendeur n’est pas tenu de retenir la meilleure offre.",
      steps: [{ key: "x", label: "Étape", amount: 1_000, kind: "add" }],
      personalSimulation: { version: 2, monthlyRent: 700 },
    } as Json;
    const plan = buildPlanEntitlements("analyse");

    const open = reportPdfLines(report, plan, ["tribunal", "notary_online"]).join("\n");
    expect(open).toContain("Offre plafond (simulation): 123");

    const closed = reportPdfLines(report, plan, ["tribunal"]);
    const text = closed.join("\n");
    expect(closed.slice(closed.indexOf("Offre plafond (simulation)"))).toContain(
      "Plafond momentanément indisponible.",
    );
    expect(text).not.toMatch(/123\s?000|150\s?000/);
    expect(text).not.toContain("Le calcul");
    expect(text).not.toContain("Le vendeur n’est pas tenu");
    expect(text).not.toContain("Scénario personnel sauvegardé");
    // The financing dossier does not carry the amount either.
    expect(
      closed.some((line) => line.startsWith("Offre plafond (simulation): non renseigné")),
    ).toBe(true);
  });

  it("keeps « Enchère plafond (simulation) » for a report saved before the regimes, with no notarial mention", () => {
    const lines = reportPdfLines(reportWithRentalScenario(), buildPlanEntitlements("analyse"));
    expect(lines.some((line) => line.startsWith("Enchère plafond (simulation): 80"))).toBe(true);
    expect(
      lines.some((line) => /Hors débours|prix de réserve|Frais estimés, à confirmer/.test(line)),
    ).toBe(false);
  });

  it("prints personal hypotheses and results instead of default rentability metrics", () => {
    const lines = reportPdfLines(reportWithRentalScenario(), buildPlanEntitlements("analyse"));

    expect(lines).toContain("Hypothèses de location de l’acheteur");
    expect(lines.some((line) => line.includes("Loyer hors charges: 700"))).toBe(true);
    expect(lines.some((line) => line.includes("Vacance locative: 5 %"))).toBe(true);
    expect(lines.some((line) => line.includes("Charges non récupérables: 1 200"))).toBe(true);
    expect(lines.some((line) => line.includes("Mensualité de financement: 430"))).toBe(true);
    expect(lines.some((line) => line.includes("Rendement net d’exploitation: 6,1 %"))).toBe(true);
    expect(
      lines.some((line) =>
        line.startsWith("Reste mensuel après charges et crédit, avant impôts: -35"),
      ),
    ).toBe(true);
    expect(lines.some((line) => line.includes("Rendement brut potentiel:"))).toBe(false);
    expect(lines.some((line) => line.includes("Rendement net estimé:"))).toBe(false);
    expect(lines.some((line) => line.includes("Reste mensuel estimé:"))).toBe(false);
  });

  it("applique le filtre des textes à la lecture et garde l'adresse des pièces", () => {
    const report = reportWithRentalScenario();
    const snapshot = report.report_snapshot as { sale: Record<string, unknown> };
    const lines = reportPdfLines(
      {
        ...report,
        report_snapshot: {
          ...snapshot,
          sale: {
            ...snapshot.sale,
            title: null,
            description: "Bien appartenant à Monsieur TESTEUR Jean-Claude, retraité.",
          },
          analysis: {
            ...asRecord(asRecord(snapshot).analysis),
            urbanPlanningAnalysis: {
              available: true,
              items: [
                {
                  label: "Servitude",
                  source: "PV_Testeur.pdf · page 3",
                  detail: "pv PV_Testeur.pdf",
                },
              ],
            },
          },
          sourceTraceability: {
            entries: [
              { kind: "a", label: "PV_Testeur.pdf", url: "https://example.test/M.Testeur.pdf" },
            ],
          },
        } as Json,
      },
      buildPlanEntitlements("analyse"),
    );

    const text = lines.join("\n");
    expect(text).not.toMatch(/TESTEUR|PV_Testeur/);
    expect(text).toContain("https://example.test/M.Testeur.pdf");
    expect(text).toContain("Servitude");
    expect(text).toMatch(/^Pièce jointe \| .*Source/m);
    expect(lines[0]).toBe("Rapport Bien - Bordeaux 33");
  });

  it("prints a starting price of 0 as not communicated, never as 0 €", () => {
    const report = reportWithRentalScenario();
    const snapshot = report.report_snapshot as { sale: Record<string, unknown> };
    const lines = reportPdfLines(
      {
        ...report,
        report_snapshot: { ...snapshot, sale: { ...snapshot.sale, startingPrice: 0 } } as Json,
      },
      buildPlanEntitlements("analyse"),
    );

    expect(lines).toContain("Mise à prix: Prix non communiqué");
    expect(lines.some((line) => line.startsWith("Mise à prix: 0"))).toBe(false);
  });

  it("identifies blank expense fields while keeping an explicit zero distinguishable", () => {
    const lines = reportPdfLines(
      reportWithRentalScenario({
        monthlyRent: "700",
        vacancyRatePct: "5",
        annualNonRecoverableCharges: "",
        annualPropertyTax: "",
        annualLandlordInsurance: "0",
      }),
      buildPlanEntitlements("analyse"),
    );

    expect(
      lines.some(
        (line) =>
          line.includes("Postes de charges à 0 €: laissés vides, comptés à 0 €") &&
          line.includes("charges non récupérables") &&
          line.includes("taxe foncière"),
      ),
    ).toBe(true);
    expect(lines.some((line) => line.includes("Assurance propriétaire: 0"))).toBe(true);
  });
});

describe("titre, métadonnées et nom de fichier du PDF", () => {
  const reportOf = (sale?: Record<string, unknown>): SavedReportRow => {
    const report = reportWithRentalScenario();
    const snapshot = report.report_snapshot as { sale: Record<string, unknown> };
    return {
      ...report,
      id: "12345678-aaaa-bbbb-cccc-1234567890ab",
      report_snapshot: { ...snapshot, sale: sale ?? snapshot.sale } as Json,
    };
  };

  it("construit le titre et le nom de fichier de la vente de l'instantané", () => {
    const { title, filename } = reportPdfIdentity(reportOf());

    expect(title).toBe("Rapport Bien - Bordeaux 33");
    expect(filename).toBe("rapport-bien-bordeaux-33-12345678.pdf");
  });

  it("écrit le titre construit de la vente sur les pages et dans /Info /Title", () => {
    const report = reportOf({ city: "Bordeaux", department: "33" });
    const { title } = reportPdfIdentity(report);
    const input = reportDocument(report, buildPlanEntitlements("analyse"));
    const raw = Buffer.from(createBlockPdf(input)).toString("latin1");
    // /Info /Title est écrit en UTF-16BE hexadécimal : on compare aussi sous cette forme.
    const hex = (text: string) =>
      Array.from(text, (char) => char.charCodeAt(0).toString(16).padStart(4, "0"))
        .join("")
        .toUpperCase();

    expect(input.title).toBe(title);
    expect(raw.toUpperCase()).toContain(hex("Rapport Bien - Bordeaux 33"));
  });

  it("nomme le fichier en ASCII, accents retirés", () => {
    const { title, filename } = reportPdfIdentity(
      reportOf({ propertyType: "Appartement", city: "Saint-Étienne" }),
    );

    expect(title).toBe("Rapport Appartement - Saint-Étienne");
    expect(filename).toBe("rapport-appartement-saint-etienne-12345678.pdf");
  });
});

describe("mention de la taxe foncière non comptée", () => {
  const lines = (ceiling: Record<string, unknown>) =>
    reportPdfLines(
      { ...reportWithRentalScenario(), ceiling_snapshot: ceiling as Json },
      buildPlanEntitlements("analyse"),
    );

  it("l'écrit sous le plafond quand la taxe foncière n'est pas renseignée", () => {
    const out = lines({ available: true, maxBid: 120_000, propertyTaxMissing: true });
    const ceilingIndex = out.findIndex((line) => line.startsWith("Enchère plafond (simulation):"));
    expect(ceilingIndex).toBeGreaterThan(-1);
    expect(out.slice(ceilingIndex + 1, ceilingIndex + 4)).toContain("Taxe foncière non comptée.");
  });

  it("ne l'écrit pas quand la taxe est renseignée, absente du rapport enregistré ou le plafond indisponible", () => {
    for (const ceiling of [
      { available: true, maxBid: 120_000, propertyTaxMissing: false },
      { available: true, maxBid: 120_000 },
      { available: false, reason: "Aucune enchère rentable", propertyTaxMissing: true },
    ]) {
      expect(lines(ceiling)).not.toContain("Taxe foncière non comptée.");
    }
  });
});

describe("rapport au snapshot clairsemé", () => {
  const sparse = (): SavedReportRow => ({
    ...reportWithRentalScenario(),
    report_snapshot: {
      generatedAt: "2026-10-02T10:00:00.000Z",
      sale: { title: "Maison test" },
      analysis: {
        valuationAudit: {},
        audienceReadinessAnalysis: {},
        opportunity: { score: null, apparentDiscountPct: null },
      },
    } as Json,
    ceiling_snapshot: {
      available: true,
      personalSimulation: { version: 2, choices: {} },
      steps: [
        { key: "sans-montant", label: "Étape sans montant", kind: "minus" },
        { key: "montant-nul", label: "Étape à montant nul", amount: null, kind: "add" },
        { key: "reel", label: "Étape réelle", amount: 12_000, kind: "add" },
      ],
      personalRentalScenario: {
        inputs: { vacancyRatePct: 5 },
        result: { monthlyCashFlow: null },
      },
    } as Json,
  });
  const text = () => reportPdfLines(sparse(), buildPlanEntitlements("analyse")).join("\n");

  it("n'écrit ni null, ni undefined, ni NaN, ni « - 0 € »", () => {
    expect(text()).not.toMatch(/\bnull\b|undefined|NaN|- 0\s€/);
  });

  it("écrit « non calculé » ou « non renseigné » au lieu d'un score, d'une progression ou d'un montant inventés", () => {
    const out = text();
    expect(out).toContain("Valeur médiane estimée: Non calculée");
    expect(out).toContain("Loyer hors charges: non renseigné");
    expect(out).toContain("Taxe foncière: non renseigné");
    expect(out).not.toMatch(/0\/100|\b0 point|Prix non communiqué \/ /);
  });

  it("n'écrit ni la marge de sécurité ni l'étape du plafond sans donnée", () => {
    const out = text();
    expect(out).not.toContain("Marge de sécurité");
    expect(out).not.toContain("Étape sans montant");
    expect(out).not.toContain("Étape à montant nul");
    expect(out).toContain("Étape réelle | +\u00a012");
  });

  it.each([
    [0, "0 vente comparable", "0 pièce"],
    [1, "1 vente comparable", "1 pièce"],
    [2, "2 ventes comparables", "2 pièces"],
    [null, null, "Non renseigné"],
  ])("accorde l'échantillon et les documents avec leur nombre (%s)", (count, sales, documents) => {
    const report = sparse();
    report.report_snapshot = {
      sale: { title: "Maison test" },
      analysis: { documentsCount: count, valueEstimate: { sampleSize: count } },
    } as Json;
    const lines = reportPdfLines(report, buildPlanEntitlements("analyse"));
    expect(lines.find((line) => line.startsWith("Ventes comparées: "))).toBe(
      sales ? `Ventes comparées: ${sales}` : undefined,
    );
    expect(lines).toContain(`Pièces repérées: ${documents}`);
  });

  it("dit pourquoi la décote manque au lieu d'un tiret", () => {
    const report = sparse();
    report.report_snapshot = {
      sale: { title: "Maison test" },
      analysis: {
        opportunity: {
          apparentDiscountPct: null,
          apparentDiscountNote: "Bien occupé : l’écart n’est pas indiqué.",
        },
      },
    } as Json;
    const lines = reportPdfLines(report, buildPlanEntitlements("analyse"));
    expect(lines).toContain(
      "Écart entre la mise à prix et la valeur estimée: Bien occupé : l’écart n’est pas indiqué.",
    );
  });

  it.each([
    [20, "Écart entre la mise à prix et la valeur estimée: 20 % sous la valeur estimée (base DVF)"],
    [
      -15,
      "Écart entre la mise à prix et la valeur estimée: 15 % au-dessus de la valeur estimée (base DVF)",
    ],
    [0, "Écart entre la mise à prix et la valeur estimée: 0 %"],
  ])("écrit le sens de l'écart %s, en valeur absolue", (apparentDiscountPct, line) => {
    const report = sparse();
    report.report_snapshot = {
      sale: { title: "Maison test" },
      analysis: { opportunity: { apparentDiscountPct } },
    } as Json;
    const lines = reportPdfLines(report, buildPlanEntitlements("analyse"));
    expect(lines).toContain(line);
  });

  it("donne le libellé courant du contrôle d'écart d'un rapport enregistré sous l'ancien", () => {
    const report = sparse();
    report.report_snapshot = {
      sale: { title: "Maison test" },
      analysis: {
        valuationAudit: {
          checkpoints: [
            {
              key: "deviation",
              label: "Décote vs marché",
              status: "risk",
              detail: "30 % sous la médiane DVF.",
            },
            { key: "sample_size", label: "Taille d'échantillon", status: "ok", detail: "40." },
          ],
          riskFlags: ["Décote vs marché", "Rayon de marché"],
        },
      },
    } as Json;
    const out = reportPdfLines(report, buildPlanEntitlements("analyse")).join("\n");
    expect(out).toContain("Risque | Mise à prix vs médiane DVF | 30 % sous la médiane DVF.");
    // Un contrôle passé ne s'imprime pas ; un point à risque sans contrôle garde sa ligne.
    expect(out).not.toContain("Taille d'échantillon");
    expect(out.match(/Mise à prix vs médiane DVF/g)).toHaveLength(1);
    expect(out).toContain("À vérifier | Rayon de marché");
    expect(out).not.toMatch(/décote/i);
  });

  it("écrit dans les mots courants les phrases d'un rapport enregistré avant leur renommage", () => {
    const report = sparse();
    report.report_snapshot = {
      sale: { title: "Maison test" },
      analysis: {
        valuationAudit: {
          available: true,
          checkpoints: [
            {
              key: "outliers",
              label: "Valeurs écartées",
              status: "risk",
              detail: "45 % de valeurs écartées, marché dispersé.",
              action: "Augmenter la décote de sécurité ou segmenter le périmètre.",
            },
            {
              key: "deviation",
              label: "Décote vs marché",
              status: "risk",
              detail: "12 % au-dessus de la médiane DVF.",
              action: "Revoir la stratégie : la mise à prix ne présente pas de décote apparente.",
            },
          ],
          decisionImpact:
            "Utiliser la médiane comme repère, mais appliquer une décote de prudence avant le plafond.",
          nextActions: [
            "Augmenter la décote de sécurité ou segmenter le périmètre.",
            "Revoir la stratégie : la mise à prix ne présente pas de décote apparente.",
          ],
          limitations: ["Sans référence marché, toute décote apparente reste indicative."],
        },
        renovationAnalysis: {
          decisionImpact:
            "Ne pas fixer la mise maximale sans devis ou visite technique : le coût complet peut absorber toute la décote.",
        },
      },
    } as Json;
    report.ceiling_snapshot = {
      available: true,
      maxBid: 80_000,
      steps: [{ key: "rented", label: "Décote du bien loué", amount: -12_000, kind: "minus" }],
    } as Json;
    const out = reportPdfLines(report, buildPlanEntitlements("analyse")).join("\n");

    expect(out).toContain(
      "Risque | Valeurs écartées | 45 % de valeurs écartées, marché dispersé. | Augmenter la marge de sécurité ou segmenter le périmètre.",
    );
    expect(out).toContain(
      "Risque | Mise à prix vs médiane DVF | 12 % au-dessus de la médiane DVF. | Revoir le scénario : la mise à prix dépasse déjà la médiane DVF.",
    );
    expect(out).toContain(
      "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber tout l’écart avec le marché.",
    );
    expect(out).toContain("Réduction pour bien loué | -\u00a012");
    expect(out).not.toMatch(/décote/i);
  });

  it("écrit dans les mots courants l'ancien résumé des comparables actifs, nombre et périmètre gardés", () => {
    const report = sparse();
    report.report_snapshot = {
      sale: { title: "Maison test" },
      analysis: {
        activeComparablesAnalysis: {
          summary:
            '7 candidat(s) dans "Bordeaux - 1 km". Aucun bien retenu selon les critères de comparaison ; aucune référence recommandée.',
        },
      },
    } as Json;
    const out = reportPdfLines(report, buildPlanEntitlements("analyse")).join("\n");

    expect(out).toContain(
      'Biens comparables en vente: 7 candidat(s) dans "Bordeaux - 1 km". Aucun bien retenu selon les critères de comparaison.',
    );
    expect(out).not.toMatch(/recommand/i);
  });
});

describe("libellés des scores d'un rapport enregistré avant le 08/11/2026", () => {
  it("recalcule le libellé depuis le score au lieu de reprendre l'ancien qualificatif", () => {
    const report = reportWithRentalScenario();
    report.report_snapshot = {
      generatedAt: "2026-10-02T10:00:00.000Z",
      sale: { title: "Maison test" },
      analysis: {
        opportunity: {
          score: 84,
          label: "Très favorable",
          rentabilityScore: { score: 82, label: "Très rentable à confirmer" },
        },
      },
    } as Json;
    report.ceiling_snapshot = { available: true, maxBid: 80_000 } as Json;
    const text = reportPdfLines(report, buildPlanEntitlements("analyse")).join("\n");
    expect(text).not.toMatch(/Score du dossier|84\/100/);
    expect(text).toContain("Score de rentabilité: 82/100, score élevé (hypothèses à confirmer)");
    expect(text).not.toMatch(/Très favorable|Très rentable/);
  });
});

it("dit « non calculé », comme la page partagée, de ce que le modèle n'a pas, et ne compte pas zéro pièce faute de décompte", () => {
  const report = reportWithRentalScenario();
  report.report_snapshot = {
    generatedAt: "2026-12-20T10:00:00.000Z",
    sale: { title: "Maison test" },
    analysis: {
      opportunity: { rentabilityScore: { available: false, reason: "bien occupé" } },
    },
  } as Json;
  report.ceiling_snapshot = { available: true, maxBid: 80_000 } as Json;
  const lines = reportPdfLines(report, buildPlanEntitlements("analyse"));

  expect(lines).toEqual(
    expect.arrayContaining([
      "Valeur médiane estimée: Non calculée",
      "Écart entre la mise à prix et la valeur estimée: Non calculé",
      "Estimation: Non calculés : prix médian au m², fourchette de valeur",
      "Rendement et trésorerie: Non calculés : rendement brut, rendement net, reste mensuel, score de rentabilité (bien occupé)",
      "Frais et coût à la mise à prix: Non calculés",
      "Pièces repérées: Non renseigné",
    ]),
  );
});

describe("property report PDF: cadastre and valuation audit", () => {
  function reportWithAnalysis(extra: Record<string, unknown>): SavedReportRow {
    const report = reportWithRentalScenario();
    const snapshot = report.report_snapshot as Record<string, Record<string, unknown>>;
    return {
      ...report,
      report_snapshot: { ...snapshot, analysis: { ...snapshot.analysis, ...extra } } as Json,
    };
  }

  it.each([
    [["123"], "Cadastre | Section AB n° 123 | "],
    [["123", "124"], "Cadastre | Section AB n° 123, Section AB n° 124 | "],
  ])("prints the cadastral references written by the analysis: %j", (numbers, line) => {
    const lines = reportPdfLines(
      reportWithAnalysis({
        cadastralAnalysis: {
          references: numbers.map((number) => ({
            section: "AB",
            number,
            raw: `AB ${number}`,
            source: "listing",
            confidence: "direct",
          })),
        },
      }),
      buildPlanEntitlements("analyse"),
    );

    expect(lines).toContain(line);
  });

  it("prints a risky valuation checkpoint as such, not « À vérifier », and no passed one", () => {
    const lines = reportPdfLines(
      reportWithAnalysis({
        valuationAudit: {
          checkpoints: [
            { status: "ok", label: "Échantillon" },
            { status: "risk", label: "Écart au marché" },
          ],
        },
      }),
      buildPlanEntitlements("analyse"),
    );

    expect(lines).toContain("Risque | Écart au marché |  | ");
    expect(lines.join("\n")).not.toContain("| Échantillon");
  });
});

describe("travaux non déduits du plafond", () => {
  const NOTE = `Travaux non déduits du plafond (budget indicatif : ${formatPrice(23_800)} à ${formatPrice(54_400)}).`;
  const fees = { key: "fees", label: "Frais", amount: -24_000, kind: "minus" };
  const linesFor = (
    ceiling: Record<string, unknown>,
    budgetRange: unknown = { lowEur: 23_800, highEur: 54_400 },
  ) => {
    const report = reportWithRentalScenario();
    report.report_snapshot = {
      sale: { title: "Appartement test" },
      analysis: { renovationAnalysis: { budgetRange } },
    } as Json;
    report.ceiling_snapshot = { available: true, maxBid: 172_000, ...ceiling } as Json;
    return reportPdfLines(report, buildPlanEntitlements("analyse"));
  };

  it("le dit juste après le plafond, avec le budget indicatif", () => {
    const lines = linesFor({ steps: [fees], propertyTaxMissing: true });
    const index = lines.findIndex((line) => line.startsWith("Enchère plafond (simulation):"));
    expect(lines.slice(index + 2, index + 4)).toEqual([NOTE, "Taxe foncière non comptée."]);
  });

  it.each([
    ["travaux déduits", { steps: [{ ...fees, key: "works" }, fees] }, undefined],
    ["étapes sans clé", { steps: [{ label: "Frais", amount: -24_000 }] }, undefined],
    ["sans étape", {}, undefined],
    ["plafond indisponible", { available: false, steps: [fees] }, undefined],
    ["sans budget de travaux", { steps: [fees] }, null],
    ["bien en bon état", { steps: [fees] }, { lowEur: 0, highEur: 9_000 }],
    ["bien en bon état, au m²", { steps: [fees] }, { lowPerM2: 0, highPerM2: 150 }],
  ])("n'écrit rien : %s", (_label, ceiling, budgetRange) => {
    expect(linesFor(ceiling, budgetRange).join("\n")).not.toContain("Travaux non déduits");
  });
});

it("imprime tous les points à vérifier et toute la préparation", () => {
  const report = reportWithRentalScenario();
  const items = (name: string, count: number) =>
    Array.from({ length: count }, (_, index) => ({
      label: `${name} n° ${index + 1}`,
      status: "to_do",
      priority: "medium",
    }));
  report.report_snapshot = {
    sale: { title: "Appartement test" },
    analysis: {
      audienceReadinessAnalysis: { checklist: items("Étape", 14) },
      legalAttentionAnalysis: { items: items("Point", 12) },
    },
  } as Json;
  const lines = reportPdfLines(report, buildPlanEntitlements("analyse"));
  const text = lines.slice(lines.indexOf("Points à vérifier dans les pièces")).join("\n");
  expect(text.match(/Étape n° \d+/g)).toHaveLength(14);
  expect(text.match(/Point n° \d+/g)).toHaveLength(12);
});

describe("écart au marché volontairement non indiqué, rapport enregistré", () => {
  it.each(["occupied", "occupancy_unknown"] as const)(
    "le motif est dit une fois, sans pourcentage (%s)",
    (gapWithheld) => {
      const note = describeMarketGap({ discountPct: null, gapWithheld });
      const report = reportWithRentalScenario();
      report.report_snapshot = {
        sale: { title: "Appartement test" },
        analysis: {
          opportunity: { apparentDiscountPct: null, apparentDiscountNote: note },
          valuationAudit: {
            score: 74,
            checkpoints: [
              {
                key: "deviation",
                status: "risk",
                detail: "18 % au-dessus de la médiane DVF.",
                action: "Revoir le scénario : la mise à prix dépasse déjà la médiane DVF.",
              },
            ],
            riskFlags: ["Décote vs marché", "Rayon de marché"],
            nextActions: ["Revoir le scénario : la mise à prix dépasse déjà la médiane DVF."],
          },
        },
      } as Json;
      const text = reportPdfLines(report, buildPlanEntitlements("analyse")).join("\n");
      expect(text).toContain(`Écart entre la mise à prix et la valeur estimée: ${note}`);
      // Dit une seule fois : le contrôle d'écart ne le répète pas.
      expect(text.split(String(note))).toHaveLength(2);
      expect(text).not.toMatch(/18 %|dépasse déjà/);
    },
  );
});
