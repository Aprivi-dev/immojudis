import { describe, expect, it } from "vitest";
import { dedupeEvidence } from "@/lib/analysis-text";
import { collectSaleTextCandidates } from "@/lib/sale-text-candidates";
import type { AuctionSale, SaleDocumentRich, SaleRisk } from "@/lib/types";

function sale(overrides: Partial<AuctionSale> = {}): AuctionSale {
  return {
    description: "Texte de l'annonce",
    source_description: "Texte de la source",
    risk_notes: "Note rédigée par le modèle",
    source_blocks: { occupation: "Loué", travaux: { toiture: "à refaire" }, vide: null },
    source_blocks_by_source: { licitor: { occupation: "Libre" } },
    documents_rich: null,
    risks: null,
    ...overrides,
  } as AuctionSale;
}

const documents = [
  { type: "pv", document_type: "PV de description", label: "Procès-verbal" },
] as SaleDocumentRich[];

const risks = [
  {
    risk_type: "occupation",
    risk_label: "Bien occupé",
    evidence: "occupé",
    evidence_json: { excerpt: "bail en cours", reasoning: "texte du modèle" },
    occurrences: [],
  },
] as unknown as SaleRisk[];

const texts = (candidates: { text: string; source: string }[]) =>
  candidates.map(({ text, source }) => `${source} | ${text}`);

describe("collectSaleTextCandidates", () => {
  it("lit les sources demandées dans l'ordre : descriptions, blocs, pièces, risques", () => {
    const candidates = collectSaleTextCandidates(sale(), {
      descriptions: "each",
      sourceFields: () => true,
      documents,
      risks,
    });

    expect(texts(candidates)).toEqual([
      "Description annonce | Texte de l'annonce",
      "Description source | Texte de la source",
      "Données source | occupation: Loué",
      "Données source | travaux.toiture: à refaire",
      "Données source | vide: null",
      "Données source licitor | occupation: Libre",
      "Pièces du dossier | pv PV de description Procès-verbal",
      "Preuves de risques | Bien occupé",
      "Preuves de risques | occupé",
      "Preuves de risques | bail en cours",
    ]);
  });

  it("ne lit jamais `risk_notes`, texte du pipeline relu", () => {
    const candidates = collectSaleTextCandidates(sale(), {
      descriptions: "each",
      sourceFields: () => true,
      documents,
      risks,
    });

    expect(candidates.some(({ text }) => text.includes("Note rédigée"))).toBe(false);
  });

  it("`one` lit la description de la source, à défaut celle de l'annonce, une seule fois", () => {
    expect(texts(collectSaleTextCandidates(sale(), { descriptions: "one" }))).toEqual([
      "Description source | Texte de la source",
    ]);
    expect(
      texts(collectSaleTextCandidates(sale({ source_description: null }), { descriptions: "one" })),
    ).toEqual(["Description source | Texte de l'annonce"]);
  });

  it("joint à une description ses retours à la ligne, sans changer le texte lu", () => {
    const listing = sale({
      description: "Appartement  T2\r\nLoué 450 €",
      source_description: "Studio",
    });
    expect(collectSaleTextCandidates(listing, { descriptions: "each" })).toEqual([
      {
        text: "Appartement T2 Loué 450 €",
        source: "Description annonce",
        lines: "Appartement T2\nLoué 450 €",
      },
      { text: "Studio", source: "Description source" },
    ]);
  });

  it("sans option, ne lit aucune source", () => {
    expect(collectSaleTextCandidates(sale({ documents_rich: documents, risks }), {})).toEqual([]);
  });

  it("ne garde que les champs retenus, avec leur chemin et leur valeur", () => {
    const candidates = collectSaleTextCandidates(sale(), {
      sourceFields: ({ path }) => path.startsWith("occupation"),
    });

    expect(candidates).toEqual([
      {
        text: "occupation: Loué",
        source: "Données source",
        field: { path: "occupation", value: "Loué" },
        displayText: "Occupation : Loué",
      },
      {
        text: "occupation: Libre",
        source: "Données source licitor",
        field: { path: "occupation", value: "Libre" },
        displayText: "Occupation : Libre",
      },
    ]);
  });

  it("transmet les options de lecture des risques", () => {
    const candidates = collectSaleTextCandidates(sale(), {
      risks,
      riskOptions: { withType: true },
    });

    expect(texts(candidates)).toEqual([
      "Preuves de risques | occupation",
      "Preuves de risques | Bien occupé",
      "Preuves de risques | occupé",
      "Preuves de risques | bail en cours",
    ]);
  });
});

describe("texte montré d'un candidat", () => {
  const shown = (overrides: Partial<AuctionSale>, options: { withType?: boolean } = {}) => {
    const subject = sale({ source_blocks: null, source_blocks_by_source: null, ...overrides });
    return collectSaleTextCandidates(subject, {
      sourceFields: () => true,
      documents: subject.documents_rich,
      risks: subject.risks,
      riskOptions: options,
    }).map(({ text, displayText }) => displayText ?? text);
  };

  it.each([
    [{ etat: "Rafraîchissement à prévoir" }, "État : Rafraîchissement à prévoir"],
    [{ usage: "Habitation" }, "Usage : Habitation"],
    [{ etat: "RENOVER" }, "État : à rénover"],
    [{ occupation: "owner_occupied" }, "Occupation : Occupé par le propriétaire"],
    [{ a: { bien: [{ remarque: "Toiture à refaire" }] } }, "Toiture à refaire"],
    [{ travaux: { state: "observed", value: "Toiture à refaire" } }, "Travaux : Toiture à refaire"],
    [{ travaux: "Travaux à prévoir" }, "Travaux à prévoir"],
    [{ travaux: null }, "Valeur non renseignée"],
    [{ urbanisme: { schema_version: "urban_v1" } }, "Information présente dans les données source"],
    [{ dpe: { score_interne: 230 } }, "Information présente dans les données source"],
  ])("champ %j : « %s »", (blocks, text) => {
    const texts = shown({ source_blocks: blocks });
    expect(texts).toContain(text);
    expect(texts.join(" ")).not.toMatch(/[a-z]+_[a-z]+|\.[a-z]|\[\d|observed/);
  });

  it("une pièce par son nom, un risque par ses mots", () => {
    expect(
      shown(
        {
          documents_rich: [
            { type: "pv_huissier", document_type: "pv_huissier", label: "PV - exemple" },
            { type: "cahier_conditions_vente", document_type: null, label: null },
          ] as never,
          risks: [
            {
              risk_type: "works_risk",
              risk_label: "Travaux",
              evidence: "Toiture",
              occurrences: [{ document_type: "diagnostics_techniques", document_label: null }],
            },
          ] as never,
        },
        { withType: true },
      ),
    ).toEqual([
      "PV - exemple",
      "Cahier des conditions",
      "Travaux",
      "Travaux",
      "Toiture",
      "Diagnostics techniques",
    ]);
  });
});

describe("dedupeEvidence", () => {
  it("garde la première preuve par statut, extrait (sans accents ni casse) et provenance", () => {
    const evidence = [
      { status: "occupied", excerpt: "Bien occupé", source: "Description annonce", label: "a" },
      { status: "occupied", excerpt: "bien OCCUPE", source: "Description annonce", label: "b" },
      { status: "occupied", excerpt: "Bien occupé", source: "Description source", label: "c" },
      { status: "rented", excerpt: "Bien occupé", source: "Description annonce", label: "d" },
    ];

    expect(dedupeEvidence(evidence).map(({ label }) => label)).toEqual(["a", "c", "d"]);
  });
});
