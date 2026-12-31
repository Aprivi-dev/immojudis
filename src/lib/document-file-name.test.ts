import { describe, expect, it } from "vitest";
import { buildCadastralAnalysis, formatCadastralReference } from "./cadastre-analysis";
import { isDocumentOfKind, isFileNameLabel, readableDocumentLabel } from "./document-file-name";
import { EXAMPLE_SALE } from "./example-sale";
import { leaseMentionSources } from "./lease-mention";
import { buildStatePilot } from "./professional-pilot-state";
import type { AuctionSale } from "./types";
import { buildUrbanPlanningAnalysis } from "./urban-planning-analysis";

const url = (name: string) => `https://pieces.example.fr/${encodeURIComponent(name)}`;

describe("isFileNameLabel", () => {
  it("reconnaît un nom de fichier suivi de paramètres, d'une taille, d'un point ou d'un caractère invisible", () => {
    const extensions = "pdf docx rtf txt xls xlsx ods csv zip webp heic gif pdf.p7m JPG".split(" ");
    const endings = [
      ...[
        "?v=2",
        "#page=3",
        " 350 Ko",
        " (1,2 Mo)",
        " (1)",
        " (PDF, 1,2 Mo)",
        " (nouvelle fenêtre)",
      ],
      ...[" [PDF]", " (PDF) (350 Ko)", " - 1,2 Mo", ", 3 pages", ".", " \u200b"],
    ];
    for (const end of [...extensions, ...endings.map((ending) => `pdf${ending}`), "p\u200bdf"])
      expect(isFileNameLabel(`PV MARTINEAU.${end}`, null), end).toBe(true);
    for (const label of [
      "Voir fichier.pdf joint",
      "Voir annexe.pdf, page 3, pour la servitude de passage",
      "Annexe 1.",
      "Prix (1,2 Mo)",
    ])
      expect(isFileNameLabel(label, null), label).toBe(false);
  });

  it("reconnaît la fin de l'adresse sans extension, quels que soient ses séparateurs", () => {
    for (const file of ["PV_MARTINEAU.pdf", "pv-martineau.PDF", "PV+MARTINEAU.zip", "PV MARTINEAU"])
      expect(isFileNameLabel("PV MARTINEAU", url(file)), file).toBe(true);
    expect(isFileNameLabel("PV MARTINEAU", url("piece.pdf"))).toBe(false);
  });

  it("compare aussi un libellé encodé, une copie numérotée, une adresse finie par « / » et tout alphabet", () => {
    expect(isFileNameLabel("PV%20MARTINEAU", url("PV_MARTINEAU.pdf"))).toBe(true);
    expect(isFileNameLabel("PV MARTINEAU (1)", url("PV_MARTINEAU.pdf"))).toBe(true);
    expect(isFileNameLabel("PV MARTINEAU", `${url("PV_MARTINEAU.pdf")}/`)).toBe(true);
    for (const label of ["PV Дупон", "杜邦", "***"])
      expect(isFileNameLabel(label, url(label)), label).toBe(true);
    expect(isFileNameLabel("PV Дупон", url("PV.pdf"))).toBe(false);
  });

  it("lit un libellé très long sans délai", () => {
    const start = performance.now();
    for (const part of [".pdf?", ".pdf (", ".pdf 1", "(1) "])
      isFileNameLabel(part.repeat(32_000 / part.length) + "x", null);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("garde un libellé fait de mots de pièce et de nombres, même s'il est la fin de l'adresse", () => {
    const labels = [
      ...["Affiche", "Cahier des conditions de vente", "Procès-verbal", "Annexe 2", "Loi Carrez"],
      ...["Plan de masse", "État hypothécaire", "Assainissement", "Fiche de renseignements"],
      ...["Attestation de superficie", "Jugement d'orientation"],
    ];
    for (const label of labels) expect(isFileNameLabel(label, url(`${label}.pdf`))).toBe(false);
    // Des mots de pièce qui sont aussi des noms de famille.
    for (const label of ["Le Bail", "PV Masse", "Carrez"])
      expect(isFileNameLabel(label, url(`${label}.pdf`)), label).toBe(true);
    // Un nombre seul ne nomme rien.
    expect(isFileNameLabel("20251119", url("20251119.pdf"))).toBe(true);
  });
});

describe("readableDocumentLabel", () => {
  const named = (file: string, type: string | null = "pdf") =>
    readableDocumentLabel(file, url(file), type);

  it("sans type utile, nomme la pièce par les mots sûrs de son fichier, jamais par les autres", () => {
    const expected = {
      "CCV du 19.11.2025.pdf": "Cahier des conditions",
      "cahier_des_charges_MARTINEAU.pdf": "Cahier des conditions",
      "Conditions-de-vente.pdf": "Conditions de vente",
      "MARTINEAU_PV_descriptif.pdf": "PV descriptif",
      "Procès-verbal de description.pdf": "PV descriptif",
      "PV de constat annexé au cahier des charges.pdf": "PV de commissaire de justice",
      "PV_huissier_MARTINEAU.pdf": "PV de commissaire de justice",
      "PV notaire.pdf": "PV de notaire",
      "Procès-verbal MARTINEAU.pdf": "Procès-verbal",
      "pv-assemblée-générale.pdf": "Copropriété",
      "PV AG 2023.pdf": "Copropriété",
      "DPE_MARTINEAU.pdf": "Diagnostics techniques",
      "bail_annule.pdf": "Bail / occupation",
      "plan_cadastral_AB12.pdf": "Cadastre / plan",
      "plan de masse.pdf": "Cadastre / plan",
      "Titre de propriété.pdf": "Titre de propriété",
      "certificat-durbanisme.pdf": "Urbanisme",
      "plan local d'urbanisme.pdf": "Urbanisme",
      "permis d'aménager.pdf": "Urbanisme",
      "servitudes.pdf": "Urbanisme",
    };
    for (const [file, label] of Object.entries(expected)) expect(named(file), file).toBe(label);
    for (const file of ["PV_MARTINEAU.pdf", "plan 1.pdf", "cahier MARTINEAU.pdf", "baillet.pdf"])
      expect(named(file), file).toBe("Pièce jointe");
  });

  it("le type connu l'emporte, sauf le cadastre sur un nom d'urbanisme", () => {
    expect(named("scan_MARTINEAU.pdf", "pv_descriptif")).toBe("PV descriptif");
    expect(named("PLU.pdf", "cadastre")).toBe("Urbanisme");
    expect(named("MARTINEAU.pdf", "cadastre")).toBe("Cadastre / plan");
    expect(readableDocumentLabel("Annexe MARTINEAU", url("a.pdf"), "bail")).toBe(
      "Annexe MARTINEAU",
    );
  });
});

describe("les analyses lisent le nom d'origine, l'écran le nom lisible", () => {
  const sale = (label: string, type: string): AuctionSale => ({
    ...EXAMPLE_SALE,
    description: null,
    source_description: null,
    source_blocks: null,
    sale_procedure: null,
    sale_venue_type: "state",
    occupancy_status: "vacant",
    documents: [],
    risks: [],
    documents_rich: [{ label, url: url(label), type, extraction_status: null }],
  });

  it("zonage d'une pièce rangée au cadastre", () => {
    const value = sale("PLU.pdf", "cadastre");
    const documents = value.documents_rich!;
    const { items } = buildUrbanPlanningAnalysis({ sale: value, documents, risks: [] });
    expect(items.map(({ kind, detail }) => [kind, detail])).toContainEqual(["zoning", "Urbanisme"]);
  });

  it("référence d'une parcelle", () => {
    const analysis = buildCadastralAnalysis(sale("parcelle AB 12.pdf", "cadastre"));
    expect(analysis.references.map(formatCadastralReference).join()).toMatch(/AB.*12/);
    expect(analysis.documents.map(({ label }) => label)).toEqual(["Cadastre / plan"]);
  });

  it("bail en cours, et bail annulé qui n'en est pas un", () => {
    expect(leaseMentionSources(sale("bail_annule.pdf", "bail"), [])).toEqual([]);
    expect(leaseMentionSources(sale("bail_MARTINEAU.pdf", "bail"), [])).toHaveLength(1);
  });

  it("lien du cahier dans les étapes", () => {
    const { checks } = buildStatePilot(sale("règlement MARTINEAU.pdf", "pdf"));
    expect(checks.find(({ id }) => id === "state-conditions")?.sourceUrl).toBe(
      url("règlement MARTINEAU.pdf"),
    );
  });
});

describe("famille d'une pièce", () => {
  it.each([
    ["Relevé des charges", []],
    ["Conditions de visite", []],
    ["PV d'assemblée générale", []],
    ["PV_AG_2025.pdf", []],
    ["État descriptif de division", []],
    ["Cahier des conditions de vente", ["conditions"]],
    ["Cahier des charges", ["conditions"]],
    ["ccv_1.pdf", ["conditions"]],
    ["conditions.docx", ["conditions"]],
    ["Conditions générales de vente", ["conditions"]],
    ["PV descriptif", ["pv"]],
    ["PV_descriptif.pdf", ["pv"]],
    ["PVD.pdf", ["pv"]],
    ["Procès-verbal", ["pv"]],
    ["Procès-verbal d'assemblée générale", []],
    ["Procès-verbal de carence", []],
    ["Condition_de_vente.pdf", ["conditions"]],
    ["Constat d'huissier", ["pv"]],
    ["Procès-verbal de description", ["pv"]],
    ["DPE et GES", ["diagnostics"]],
    ["Constat amiante", ["diagnostics"]],
    ["PV descriptif et diagnostics", ["pv", "diagnostics"]],
    ["Conditions de paiement", []],
    ["Rapport de constat", ["pv"]],
    ["Conditions de la mise à prix", []],
    ["Constat d'état des lieux", []],
    ["PV1.pdf", ["pv"]],
    ["PV2", ["pv"]],
    ["Procès-verbaux", ["pv"]],
    ["Procès-verbaux de description", ["pv"]],
    ["Conditions de cession", ["conditions"]],
    ["Conditions d'enchères", ["conditions"]],
    ["Conditions de participation", ["conditions"]],
    ["Clauses et conditions", ["conditions"]],
    ["Charges et conditions", ["conditions"]],
    ["ConditionsVente.pdf", ["conditions"]],
  ])("%s", (label, expected) => {
    const kinds = (["conditions", "pv", "diagnostics"] as const).filter((kind) =>
      isDocumentOfKind({ label, type: "pdf" }, kind),
    );
    expect(kinds).toEqual(expected);
  });

  it.each([
    "PV AGO 2023",
    "PV AGE",
    "PV des AG",
    "PV des assemblées générales",
    "PV d'adjudication",
    "PV de carence",
  ])("%s n'est jamais le PV descriptif", (label) => {
    for (const type of ["pdf", "copropriete", "pv_huissier"]) {
      expect(isDocumentOfKind({ label, type }, "pv")).toBe(false);
    }
  });

  it.each([
    "Conditions de visite : commissaire de justice",
    "Signification du jugement par commissaire de justice",
    "Visite sur place - huissier",
  ])("%s, typé procès-verbal par la collecte, n'est pas le PV descriptif", (label) => {
    expect(isDocumentOfKind({ label, type: "pv_huissier" }, "pv")).toBe(false);
  });

  it.each([
    "Conditions générales",
    "Conditions de la vente interactive",
    "Conditions particulières",
    "Clauses et conditions",
  ])("%s, typé pv_notaire d'après son adresse, reste les conditions", (label) => {
    const document = { label, type: "pv_notaire", document_type: "pv_notaire" };
    expect(isDocumentOfKind(document, "conditions")).toBe(true);
    expect(isDocumentOfKind(document, "pv")).toBe(false);
  });

  it("un type précis d'une autre famille l'emporte sur le libellé", () => {
    const document = { label: "Conditions d'occupation", type: "bail" };
    expect(isDocumentOfKind(document, "conditions")).toBe(false);
  });

  it("lit aussi le type, quel que soit le libellé", () => {
    expect(isDocumentOfKind({ label: "Annexe 2", document_type: "pv_huissier" }, "pv")).toBe(true);
    expect(isDocumentOfKind({ label: "Annexe 2", type: "diagnostics" }, "diagnostics")).toBe(true);
  });
});
