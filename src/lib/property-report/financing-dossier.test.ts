import { describe, expect, it } from "vitest";
import type { Json } from "@/integrations/supabase/types";
import { formatPrice } from "@/lib/format";
import { createTextPdf, paginatePdfLines, PDF_PAGE_BREAK } from "@/lib/simple-pdf";
import { buildPlanEntitlements } from "./entitlements";
import {
  FINANCING_DOSSIER_HEADINGS,
  FINANCING_DOSSIER_TITLE,
  FINANCING_NOT_PROVIDED,
  financingDossierLines,
  reportGuarantee,
} from "./financing-dossier";
import { REPORT_PDF_HEADINGS, reportToPdfLines } from "./pdf";
import type { SavedReportRow } from "./saved-report";

type Overrides = {
  sale?: Record<string, unknown>;
  analysis?: Record<string, unknown>;
  ceiling?: Record<string, unknown> | null;
};

function report({ sale = {}, analysis = {}, ceiling = null }: Overrides = {}): SavedReportRow {
  return {
    id: "report-financing",
    user_id: "user-financing",
    sale_id: "sale-financing",
    report_kind: "opportunity",
    export_count: 0,
    last_exported_at: null,
    report_snapshot: {
      generatedAt: "2026-10-19T10:00:00.000Z",
      sale: {
        title: "Maison de 92 m² à Pau",
        city: "Pau",
        department: "64",
        displayAddress: "12 rue des Lilas, Pau",
        propertyType: "Maison",
        surface: 92,
        surfaceLabel: "92 m²",
        tribunal: "Tribunal judiciaire de Pau",
        saleDate: "2026-12-10T09:00:00.000Z",
        startingPrice: 92_000,
        venueType: "tribunal",
        legalFramework: "judicial_seizure",
        ...sale,
      },
      analysis: {
        documentsCount: 3,
        opportunity: { acquisitionCosts: { acquisitionFeesTotal: 14_300, totalCost: 106_300 } },
        auctionCostAnalysis: { consignation: { amountEur: 9_500 } },
        ...analysis,
      },
      sourceTraceability: { entries: [], limitations: [], complianceNotice: "Notice test" },
    } as Json,
    market_snapshot: {} as Json,
    environmental_snapshot: null,
    ceiling_snapshot: (ceiling === null
      ? { available: true, maxBid: 80_000 }
      : ceiling) as unknown as Json,
    share_enabled: false,
    shared_at: null,
    share_expires_at: null,
    share_view_count: 0,
    created_at: "2026-10-19T10:00:00.000Z",
    updated_at: "2026-10-19T10:00:00.000Z",
  };
}

const plan = buildPlanEntitlements("analyse");

/** Les lignes de la page « Dossier de financement » seule (jusqu'à la fin du rapport). */
function dossierLines(overrides?: Overrides): string[] {
  const lines = reportToPdfLines(report(overrides), plan);
  return lines.slice(lines.indexOf(PDF_PAGE_BREAK) + 1);
}

function valueOf(lines: string[], label: string): string {
  const line = lines.find((item) => item.startsWith(`${label}:`));
  if (!line) throw new Error(`ligne absente : ${label}`);
  return line.slice(label.length + 1).trim();
}

describe("garantie de 10 % (art. R. 322-41 du CPCE)", () => {
  const ruleEur = (startingPrice: unknown) =>
    reportGuarantee({ venueType: "tribunal", startingPrice }, {}).amountEur;

  it("suit le tableau de l'article de /ressources : 10 % de la mise à prix, 3 000 € au minimum", () => {
    expect(ruleEur(12_000)).toBe(3_000);
    expect(ruleEur(30_000)).toBe(3_000);
    expect(ruleEur(80_000)).toBe(8_000);
    expect(ruleEur(250_000)).toBe(25_000);
  });

  it("n'invente rien sans mise à prix", () => {
    for (const price of [null, undefined, 0, -5, Number.NaN, "92000"]) {
      expect(ruleEur(price)).toBeNull();
    }
  });
});

describe("garantie d'un rapport enregistré (`reportGuarantee`)", () => {
  const guaranteeOf = (consignation: Record<string, unknown>) =>
    dossierLines({ analysis: { auctionCostAnalysis: { consignation } } });
  const rule = "Garantie de 10 % de la mise à prix, minimum 3 000 € (vente au tribunal)";

  it.each([
    ["lu pour la vente", { amountEur: 2_000, origin: "sale" }],
    [
      "lu pour la vente, rapport antérieur au champ origin",
      { amountEur: 2_000, source: "Procédure de vente vérifiée" },
    ],
  ])("un montant %s n'est jamais écarté par la règle légale", (_label, consignation) => {
    expect(reportGuarantee({ venueType: "tribunal", startingPrice: 92_000 }, consignation)).toEqual(
      { amountEur: 2_000, rule: null, publishedEur: null },
    );
    expect(valueOf(guaranteeOf(consignation), "Garantie pour enchérir")).toContain(
      formatPrice(2_000),
    );
  });

  it("un montant publié inférieur à la règle : le montant calculé, l'écart en note, page et PDF", () => {
    const lines = reportToPdfLines(
      report({
        analysis: {
          auctionCostAnalysis: {
            consignation: { amountEur: 2_000, source: "Annonce de la vente" },
          },
        },
      }),
      plan,
    );
    expect(lines).toContain(
      `Garantie: ${formatPrice(9_200)} (montant calculé ; l’annonce indique ${formatPrice(2_000)} : écart à vérifier dans le cahier des conditions de vente)`,
    );
    const dossier = lines.slice(lines.indexOf(PDF_PAGE_BREAK) + 1);
    expect(valueOf(dossier, rule)).toBe(
      `${formatPrice(9_200)} (montant calculé ; l’annonce indique ${formatPrice(2_000)} : écart à vérifier dans le cahier des conditions de vente)`,
    );
  });

  it("le seul minimum de 3 000 € publié : le montant calculé, sans écart", () => {
    const lines = guaranteeOf({ amountEur: 3_000, origin: "published" });
    expect(valueOf(lines, rule)).toBe(
      `${formatPrice(9_200)} (montant calculé : à confirmer dans le cahier des conditions de vente)`,
    );
  });
});

describe("page « Dossier de financement » d'un rapport complet", () => {
  const lines = dossierLines();

  it("est la dernière page du rapport, introduite par un saut de page", () => {
    const all = reportToPdfLines(report(), plan);
    expect(all.filter((line) => line === PDF_PAGE_BREAK)).toHaveLength(1);
    expect(all.indexOf(PDF_PAGE_BREAK)).toBeGreaterThan(all.indexOf("Avertissement"));
    expect(lines[0]).toBe(FINANCING_DOSSIER_TITLE);
  });

  it("reprend la mise à prix, l'enchère plafond et les frais estimés du rapport", () => {
    expect(valueOf(lines, "Mise à prix")).toBe(formatPrice(92_000));
    expect(valueOf(lines, "Enchère plafond (simulation)")).toContain(formatPrice(80_000));
    expect(valueOf(lines, "Enchère plafond (simulation)")).toContain("pas un budget validé");
    expect(valueOf(lines, "Frais estimés hors travaux")).toContain(formatPrice(14_300));
    expect(valueOf(lines, "Frais estimés hors travaux")).toContain("estimation par défaut");
  });

  it("donne le montant indiqué dans l'annonce, pas le minimum calculé", () => {
    expect(valueOf(lines, "Garantie pour enchérir")).toBe(
      `${formatPrice(9_500)} (montant indiqué dans l’annonce : à confirmer dans le cahier des conditions de vente)`,
    );
    expect(lines.join("\n")).not.toContain(formatPrice(9_200));
  });

  it("sans montant dans l'annonce, calcule la garantie sur la mise à prix, à confirmer", () => {
    const computed = dossierLines({ analysis: { auctionCostAnalysis: {} } });
    expect(
      valueOf(computed, "Garantie de 10 % de la mise à prix, minimum 3 000 € (vente au tribunal)"),
    ).toBe(
      `${formatPrice(9_200)} (montant calculé : à confirmer dans le cahier des conditions de vente)`,
    );
    expect(computed.join("\n")).not.toContain("Montant indiqué dans l’annonce");
  });

  it("met le minimum de 3 000 € quand 10 % ne l'atteignent pas", () => {
    const small = dossierLines({
      sale: { startingPrice: 12_000 },
      analysis: { auctionCostAnalysis: {} },
    });
    expect(
      valueOf(small, "Garantie de 10 % de la mise à prix, minimum 3 000 € (vente au tribunal)"),
    ).toMatch(new RegExp(`^${formatPrice(3_000)} `));
  });

  it("ne calcule rien pour une vente au tribunal encore en cours de vérification", () => {
    const pending = dossierLines({
      sale: { venueVerificationStatus: "pending" },
      analysis: { auctionCostAnalysis: {} },
    });
    expect(
      valueOf(pending, "Garantie de 10 % de la mise à prix, minimum 3 000 € (vente au tribunal)"),
    ).toBe(FINANCING_NOT_PROVIDED);
  });

  it("donne le délai de paiement d'une saisie immobilière, sous peine de réitération des enchères", () => {
    const text = lines.join("\n");
    expect(text).toContain("deux mois après l’adjudication définitive");
    expect(text).toContain("à peine de réitération des enchères (art. R. 322-56)");
    expect(text).toContain("droits de mutation en plus du prix (art. R. 322-58)");
  });

  it("dit que la définitivité de l'adjudication et son point de départ sont à confirmer avec l'avocat", () => {
    expect(lines.join("\n")).toContain(
      "(l’adjudication devient définitive à la fin du délai de surenchère, selon l’analyse usuelle : point de départ à confirmer avec l’avocat)",
    );
    expect(lines.join("\n")).not.toContain("(suite du délai de surenchère)");
  });

  it("ne présente pas le financement du solde comme dû « sous deux mois » dans tous les cas", () => {
    const text = lines.join("\n");
    expect(text).toContain(
      "financement du solde dans le délai de paiement du prix (deux mois pour une vente au tribunal en saisie immobilière ; à vérifier dans les autres cas)",
    );
    expect(text).not.toContain("financement du solde sous deux mois");
  });

  it("aligne la défaillance de l'adjudicataire sur l'article relu : créanciers, débiteur, différence de revente", () => {
    expect(lines.join("\n")).toContain(
      "acquise aux créanciers et, le cas échéant, au débiteur si l’adjudicataire est défaillant ; la différence avec le prix de revente peut en plus être due",
    );
    expect(lines.join("\n")).not.toContain("acquise aux créanciers si l’adjudicataire");
  });

  it("explique « séquestre » au premier emploi", () => {
    expect(lines.join("\n")).toContain("séquestre (tiers qui garde les fonds)");
  });

  it("dit ce que les textes ne disent pas plutôt que de le deviner", () => {
    expect(lines.join("\n")).toContain("Imputation de la garantie sur le prix: non précisée");
  });

  it("liste les documents utiles à la banque, dont le nombre de pièces repérées", () => {
    const text = lines.join("\n");
    expect(text).toContain("Documents utiles à la banque");
    expect(text).toContain("cahier des conditions de vente");
    expect(text).toContain("pièces repérées par Immojudis: 3");
    expect(text).toContain("selon votre banque");
    expect(text).toContain("chèque de banque ou caution irrévocable (délai, coût, contrepartie)");
  });

  it("reste prudente : indicative, sans promesse ni prescription", () => {
    const text = lines.join("\n");
    expect(text).toContain(
      "Document indicatif d’Immojudis : ni offre de prêt, ni attestation. Seul un avocat peut vous conseiller.",
    );
    expect(text).not.toMatch(/\bconseil\b/i);
    expect(text).toContain("à vérifier avec votre avocat");
    expect(text.toLowerCase()).not.toMatch(
      /garanti(?!e)|vous obtiendrez|accord assuré|financement acquis/,
    );
  });

  it("annonce la date de génération du rapport", () => {
    expect(lines[1]).toContain("19 octobre 2026");
  });
});

describe("valeurs absentes", () => {
  const empty = dossierLines({
    sale: {
      title: null,
      city: null,
      department: null,
      displayAddress: null,
      address: null,
      propertyType: "Bien",
      surface: null,
      surfaceLabel: "Surface non communiquée",
      tribunal: null,
      saleDate: null,
      startingPrice: null,
      venueType: "tribunal",
    },
    analysis: {
      documentsCount: 0,
      opportunity: { acquisitionCosts: { acquisitionFeesTotal: 0 } },
      auctionCostAnalysis: {},
    },
    ceiling: { available: false, reason: "Données incomplètes", maxBid: null },
  });

  it.each([
    "Localisation",
    "Date de vente",
    "Mise à prix",
    "Enchère plafond (simulation)",
    "Frais estimés hors travaux",
    "Garantie de 10 % de la mise à prix, minimum 3 000 € (vente au tribunal)",
  ])("affiche « non renseigné » pour %s", (label) => {
    expect(valueOf(empty, label)).toBe(FINANCING_NOT_PROVIDED);
  });

  it("affiche « non renseigné » pour le type, la surface et le tribunal", () => {
    expect(valueOf(empty, "Bien")).toMatch(/ ; type: non renseigné ; surface: non renseigné$/);
    expect(valueOf(empty, "Type de vente")).toBe("vente au tribunal ; tribunal: non renseigné");
  });

  it("n'écrit pas un type non qualifié, mais garde le libellé enregistré d'un type qualifié", () => {
    const unqualified = dossierLines({ sale: { propertyType: "Bien à qualifier" } });
    expect(valueOf(unqualified, "Bien")).toContain(" ; type: non renseigné ; ");
    const house = dossierLines({ sale: { propertyType: "Maison" } });
    expect(valueOf(house, "Bien")).toContain(" ; type: Maison ; ");
  });

  it("n'affiche jamais 0 €, NaN ni undefined", () => {
    const text = empty.join("\n");
    expect(text).not.toMatch(/\b0 €|NaN|undefined|null/);
  });

  it("annonce zéro pièce comme non renseigné", () => {
    expect(empty.join("\n")).toContain("pièces repérées par Immojudis: non renseigné");
  });

  it("n'annonce pas de frais sans mise à prix, même si le rapport en contient", () => {
    const noPrice = dossierLines({
      sale: { startingPrice: 0 },
      analysis: { opportunity: { acquisitionCosts: { acquisitionFeesTotal: 5_000 } } },
    });
    expect(valueOf(noPrice, "Frais estimés hors travaux")).toBe(FINANCING_NOT_PROVIDED);
  });

  it("n'annonce pas d'enchère plafond qui n'a pas été calculée", () => {
    const uncomputed = dossierLines({ ceiling: { available: true, maxBid: null } });
    expect(valueOf(uncomputed, "Enchère plafond (simulation)")).toBe(FINANCING_NOT_PROVIDED);
  });

  it("tient sur une page même vide", () => {
    const pages = paginatePdfLines(
      [
        PDF_PAGE_BREAK,
        ...financingDossierLines({
          title: "",
          generatedAt: null,
          sale: {},
          ceiling: {},
          acquisitionCosts: {},
          announcedGuarantee: {},
          documentsCount: null,
        }),
      ],
      FINANCING_DOSSIER_HEADINGS,
    );
    expect(pages).toHaveLength(1);
  });
});

describe("cadre juridique de la vente au tribunal", () => {
  it("liquidation judiciaire : trois mois, compte du liquidateur, bénéficiaire du chèque à lire dans le cahier", () => {
    const insolvency = dossierLines({ sale: { legalFramework: "insolvency" } });
    const text = insolvency.join("\n");
    expect(valueOf(insolvency, "Délai")).toContain(
      "trois mois après l’adjudication, sur le compte ouvert par le liquidateur à la Caisse des dépôts, avec intérêts au taux légal (art. R. 643-3 du Code de commerce)",
    );
    expect(valueOf(insolvency, "Bénéficiaire du chèque")).toBe(
      "à lire dans le cahier des conditions de vente.",
    );
    // Ni le délai de deux mois ni la réitération de la saisie immobilière.
    expect(text).not.toContain("deux mois après l’adjudication définitive");
    expect(text).not.toContain("R. 322-56");
    expect(text).not.toContain("à l’ordre du séquestre");
  });

  it("liquidation judiciaire : cite le Code de commerce, pas les articles de la saisie immobilière", () => {
    const insolvency = dossierLines({ sale: { legalFramework: "insolvency" } });
    const text = insolvency.join("\n");
    // Garantie : renvoi du Code de commerce aux règles d'enchères du CPCE (R. 322-41).
    expect(text).toContain("art. R. 642-29-2 du Code de commerce, renvoi à R. 322-41 du CPCE");
    // Branche tribunal : jamais atteinte pour une vente chez notaire, donc pas de R. 642-32.
    expect(text).not.toContain("R. 642-32");
    // Frais : frais de poursuite taxés selon le cahier, sans article cité, pas R. 322-58.
    expect(text).toContain(
      "Frais de poursuite taxés en plus du prix, selon le cahier (à confirmer avec l’avocat).",
    );
    expect(text).not.toContain("L. 642-18");
    expect(text).not.toContain("R. 322-58");
    expect(text).not.toContain("art. R. 322-41 du CPCE)");
    // Les autres cadres gardent R. 322-58.
    const seizure = dossierLines({ sale: { legalFramework: "judicial_seizure" } }).join("\n");
    expect(seizure).toContain("droits de mutation en plus du prix (art. R. 322-58)");
  });

  it.each([
    ["inconnu", { legalFramework: "unknown" }],
    ["absent (rapport antérieur)", { legalFramework: undefined }],
    ["partage judiciaire", { legalFramework: "judicial_partition" }],
  ])("cadre %s : le délai de deux mois n'est pas présenté comme acquis", (_label, sale) => {
    const other = dossierLines({ sale });
    const text = other.join("\n");
    expect(valueOf(other, "Délai")).toContain(FINANCING_NOT_PROVIDED);
    expect(valueOf(other, "Délai")).toContain("cadre juridique de la vente non établi");
    expect(valueOf(other, "Délai")).toContain("à lire dans le cahier des conditions de vente");
    expect(text).not.toContain("deux mois après l’adjudication définitive (l’adjudication");
    expect(text).not.toContain("à peine de réitération des enchères");
    expect(text).not.toContain("trois mois");
  });

  it.each(["judicial_seizure", "insolvency", "judicial_partition", "unknown", undefined])(
    "la page tient sur 42 lignes pour le cadre %s",
    (legalFramework) => {
      const pages = paginatePdfLines(
        reportToPdfLines(report({ sale: { legalFramework } }), plan),
        REPORT_PDF_HEADINGS,
      );
      const last = pages[pages.length - 1];
      expect(last[0]).toEqual({ text: FINANCING_DOSSIER_TITLE, heading: true });
      expect(last.length).toBeLessThanOrEqual(42);
      expect(
        pages
          .slice(0, -1)
          .some((page) => page.some((line) => line.text === FINANCING_DOSSIER_TITLE)),
      ).toBe(false);
    },
  );
});

describe("autres types de vente", () => {
  it("ne cite pas la garantie de 10 % ni le délai de deux mois comme règle d'une vente chez le notaire", () => {
    const notary = dossierLines({ sale: { venueType: "notary", tribunal: null } });
    const text = notary.join("\n");
    expect(text).toContain("Type de vente: vente chez le notaire");
    expect(text).toContain("ne vise que les ventes au tribunal (vente chez le notaire)");
    expect(text).toContain("à lire dans l’annonce et à demander à l’organisateur");
    expect(text).not.toContain("à peine de réitération des enchères");
    expect(text).not.toContain("R. 322-41");
    expect(valueOf(notary, "Délai")).toContain("fixé par l’annonce ou le cahier des conditions");
    // Les chiffres du dossier, eux, restent ceux du rapport.
    expect(valueOf(notary, "Mise à prix")).toBe(formatPrice(92_000));
  });

  it.each([
    ["inconnu (rapport antérieur)", { venueType: undefined }],
    ["« unknown »", { venueType: "unknown" }],
    [
      "en conflit entre les sources",
      { venueType: "tribunal", venueVerificationStatus: "conflict" },
    ],
  ])(
    "type de vente %s : aucune règle du tribunal, garantie et délai « non renseigné », renvoi à l'annonce",
    (_label, sale) => {
      const uncertain = dossierLines({ sale });
      const text = uncertain.join("\n");
      expect(valueOf(uncertain, "Type de vente")).toContain(FINANCING_NOT_PROVIDED);
      expect(valueOf(uncertain, "Type de vente")).toContain("à lire dans l’annonce");
      expect(valueOf(uncertain, "Type de vente")).not.toContain("vente au tribunal ;");
      expect(valueOf(uncertain, "Garantie de 10 % de la mise à prix, minimum 3 000 €")).toContain(
        FINANCING_NOT_PROVIDED,
      );
      expect(text).toContain("à lire dans l’annonce et à demander à l’organisateur");
      expect(valueOf(uncertain, "Délai")).toContain(FINANCING_NOT_PROVIDED);
      expect(valueOf(uncertain, "Délai")).toContain("fixé par l’annonce ou le cahier");
      // Rien du tribunal : ni montant calculé, ni article, ni délai de deux mois.
      expect(text).not.toContain("R. 322-41");
      expect(text).not.toContain("R. 322-56");
      expect(text).not.toContain("à peine de réitération des enchères");
      expect(text).not.toContain(formatPrice(9_200));
      // Les chiffres du dossier restent ceux du rapport.
      expect(valueOf(uncertain, "Mise à prix")).toBe(formatPrice(92_000));
    },
  );

  it("un type de vente « tribunal » confirmé garde les règles du tribunal", () => {
    for (const status of ["verified", "cross_checked", undefined]) {
      const confirmed = dossierLines({
        sale: { venueType: "tribunal", venueVerificationStatus: status },
      });
      expect(confirmed.join("\n")).toContain("R. 322-41");
    }
  });

  it("en attente, sans montant publié : ni montant, ni forme, ni article", () => {
    const pending = dossierLines({
      sale: { venueType: "tribunal", venueVerificationStatus: "pending" },
      analysis: { auctionCostAnalysis: {} },
    });
    expect(
      valueOf(pending, "Garantie de 10 % de la mise à prix, minimum 3 000 € (vente au tribunal)"),
    ).toBe(FINANCING_NOT_PROVIDED);
    expect(pending.join("\n")).not.toMatch(/R\. 322-41|Forme:|chèque de banque à l’ordre/);
  });

  it("en attente, un montant publié : ni forme ni article, modalités à confirmer", () => {
    const pending = dossierLines({ sale: { venueVerificationStatus: "pending" } });
    expect(valueOf(pending, "Garantie pour enchérir")).toBe(
      `${formatPrice(9_500)} (montant indiqué dans l’annonce : modalités à confirmer)`,
    );
    expect(pending.join("\n")).not.toMatch(/R\. 322-41|Forme:|chèque de banque à l’ordre/);
  });
});

describe("dans le PDF", () => {
  const pdfPages = () => paginatePdfLines(reportToPdfLines(report(), plan), REPORT_PDF_HEADINGS);

  it("occupe une page à lui seul, la dernière, avec ses intertitres en gras", () => {
    const pages = pdfPages();
    const last = pages[pages.length - 1];
    expect(pages.length).toBeGreaterThan(1);
    expect(last[0]).toEqual({ text: FINANCING_DOSSIER_TITLE, heading: true });
    expect(last.filter((line) => line.heading).map((line) => line.text)).toEqual([
      ...FINANCING_DOSSIER_HEADINGS,
    ]);
    // Rien du reste du rapport sur cette page, et rien de la page sur les précédentes.
    expect(last.some((line) => line.text.startsWith("Avertissement"))).toBe(false);
    expect(
      pages.slice(0, -1).some((page) => page.some((line) => line.text === FINANCING_DOSSIER_TITLE)),
    ).toBe(false);
    expect(last.length).toBeLessThanOrEqual(42);
  });

  it("garde la pagination à jour : n/N sur chaque page, financement compris", () => {
    const pages = pdfPages();
    const text = new TextDecoder().decode(
      createTextPdf({
        title: "Rapport de la maison de Pau",
        lines: reportToPdfLines(report(), plan),
        headings: REPORT_PDF_HEADINGS,
      }),
    );
    expect(text).toContain(`/Count ${pages.length}`);
    for (let page = 1; page <= pages.length; page += 1) {
      expect(text).toContain(`(${page}/${pages.length})`);
    }
    expect(text).not.toContain(`(${pages.length + 1}/`);
  });

  it("écrit les accents et l'euro en WinAnsi", () => {
    const text = new TextDecoder().decode(
      createTextPdf({
        title: "Rapport",
        lines: reportToPdfLines(report(), plan),
        headings: REPORT_PDF_HEADINGS,
      }),
    );
    // « Garantie à remettre avant les enchères », « Synthèse », « € », « l’adjudication ».
    expect(text).toContain("Garantie \\340 remettre avant les ench\\350res");
    expect(text).toContain("Synth\\350se \\340 remettre");
    // Espace insécable (0xA0) entre les milliers et avant l'euro.
    expect(text).toContain("9\\240500\\240\\200");
    expect(text).toContain("l\\222adjudication d\\351finitive");
    expect([...text].every((character) => character.charCodeAt(0) < 128)).toBe(true);
  });
});

describe("chiffres à l'enchère plafond", () => {
  const step = (key: string, amount: number) => ({ key, label: key, amount, kind: "minus" });
  const ceilingWith = (steps: unknown[], extra: Record<string, unknown> = {}) => ({
    available: true,
    maxBid: 172_000,
    targetTotalCost: 207_000,
    steps,
    ...extra,
  });

  it("écrit les frais et le coût total enregistrés, et ce que ce coût comprend", () => {
    const lines = dossierLines({
      ceiling: ceilingWith([
        step("release", -6_000),
        step("carrying", -5_000),
        step("fees", -24_000),
      ]),
    });
    expect(valueOf(lines, "Frais estimés hors travaux")).toContain(
      `${formatPrice(14_300)} à la mise à prix, ${formatPrice(24_000)} à l’enchère plafond (estimation`,
    );
    expect(valueOf(lines, "Budget total maximal")).toBe(
      `${formatPrice(207_000)}, frais, libération et portage compris (plafond arrondi)`,
    );
  });

  it("ne cite que les étapes présentes, dans les mots d'une vente par offres", () => {
    const lines = dossierLines({
      ceiling: ceilingWith([step("works", -20_000), step("fees", -24_000)], {
        regime: "notary_online",
      }),
    });
    expect(valueOf(lines, "Budget total maximal")).toBe(
      `${formatPrice(207_000)}, frais et travaux compris (plafond arrondi)`,
    );
    expect(valueOf(lines, "Frais estimés hors travaux")).toContain(
      `${formatPrice(14_300)} à la première offre possible, ${formatPrice(24_000)} à l’offre plafond`,
    );
  });

  it("cite les travaux et leurs imprévus parmi ce que le budget comprend", () => {
    const lines = dossierLines({
      ceiling: ceilingWith(
        ["works", "contingency", "release", "carrying", "fees"].map((key) => step(key, -5_000)),
      ),
    });
    expect(valueOf(lines, "Budget total maximal")).toContain(
      ", frais, travaux, imprévus, libération et portage compris",
    );
  });

  it.each([
    ["étapes sans clé", ceilingWith([{ label: "Frais", amount: -24_000, kind: "minus" }])],
    ["sans étape", ceilingWith([])],
    ["plafond indisponible", ceilingWith([step("fees", -24_000)], { available: false })],
  ])("n'ajoute rien : %s", (_label, ceiling) => {
    expect(dossierLines({ ceiling }).join("\n")).not.toMatch(
      /€ à l’enchère plafond|Budget total maximal/,
    );
  });

  it.each(["judicial_seizure", "insolvency", "judicial_partition", undefined])(
    "la page tient sur 42 lignes avec ces deux chiffres (%s)",
    (legalFramework) => {
      const ceiling = ceilingWith(
        ["works", "contingency", "release", "carrying", "fees"].map((key) => step(key, -5_000)),
      );
      const pages = paginatePdfLines(
        reportToPdfLines(report({ sale: { legalFramework }, ceiling }), plan),
        REPORT_PDF_HEADINGS,
      );
      expect(pages.at(-1)?.[0].text).toBe(FINANCING_DOSSIER_TITLE);
      expect(pages.at(-1)?.length).toBeLessThanOrEqual(42);
    },
  );
});
