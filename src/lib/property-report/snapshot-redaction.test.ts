import { describe, expect, it } from "vitest";
import { asRecord } from "@/lib/guards";
import { redactReportSnapshot } from "./snapshot-redaction";

const FILE = "PV_Testeur_Jean.pdf";
const URL = `https://example.test/pieces/${FILE}`;

function snapshotOf(entries: unknown[], items: unknown[] = [], legalItems: unknown[] = []) {
  return redactReportSnapshot({
    analysis: {
      urbanPlanningAnalysis: { items },
      legalAttentionAnalysis: { items: legalItems },
    },
    sourceTraceability: { entries },
  });
}

describe("redactReportSnapshot", () => {
  it("remplace le nom de fichier d'une pièce par un libellé générique dans tout le rapport", () => {
    const snapshot = snapshotOf(
      [
        {
          id: "document-https-example-test-pieces-pv-testeur-jean-pdf-0",
          kind: "judicial_document",
          label: FILE,
          sourceName: "Procès-verbal",
          url: URL,
          detail: `Servitude · pv ${FILE} · page 3`,
        },
        { id: "listing-1", kind: "judicial_listing", label: "Annonce de vente" },
      ],
      [
        { key: "structured_a", source: `${FILE} · page 3`, detail: "Servitude de passage." },
        { key: "structured_b", source: "Pièces du dossier", detail: `pv ${FILE}` },
      ],
      [{ key: "risk_x", source: FILE, reason: "À qualifier." }],
    );

    expect(asRecord(snapshot.sourceTraceability).entries).toEqual([
      {
        id: "judicial_document-0",
        kind: "judicial_document",
        label: "Pièce jointe",
        sourceName: "Procès-verbal",
        url: URL,
        detail: "Servitude · pv Pièce jointe · page 3",
      },
      { id: "judicial_listing-1", kind: "judicial_listing", label: "Annonce de vente" },
    ]);
    expect(snapshot.analysis).toEqual({
      urbanPlanningAnalysis: {
        items: [
          {
            key: "structured_a",
            source: "Pièce jointe · page 3",
            detail: "Servitude de passage.",
          },
          { key: "structured_b", source: "Pièces du dossier", detail: "pv Pièce jointe" },
        ],
      },
      legalAttentionAnalysis: {
        items: [{ key: "risk_x", source: "Pièce jointe", reason: "À qualifier." }],
      },
    });
  });

  it("reconnaît un nom de fichier avec des espaces, ou sans extension quand l'adresse le donne", () => {
    const snapshot = snapshotOf(
      [
        { kind: "a", sourceName: "PV Testeur Jean.pdf", detail: "x · PV Testeur Jean.pdf" },
        {
          kind: "b",
          sourceName: "pv_testeur",
          url: "https://example.test/pv_testeur",
          detail: "y · pv_testeur",
        },
      ],
      [{ source: "pv_testeur · page 2", detail: "z" }],
    );

    expect(JSON.stringify(snapshot).replaceAll("https://example.test/pv_testeur", "")).not.toMatch(
      /testeur/i,
    );
  });

  it("applique le même filtre des textes à un rapport sans traçabilité", () => {
    const snapshot = redactReportSnapshot({
      analysis: {
        cadastralAnalysis: {
          documents: [
            { label: "Plan Testeur Jean.pdf", url: "/pieces/plan.pdf" },
            { label: FILE, url: URL },
          ],
          sources: ["Plan Testeur Jean.pdf", FILE, "Surface terrain"],
        },
        urbanPlanningAnalysis: {
          items: [
            { key: `document_servitude_${FILE}`, detail: "Plan Testeur Jean.pdf" },
            { key: "permit_0", detail: "Voir annexe_testeur.DOCX, page 2." },
          ],
        },
        risks: [{ evidence: `Relevé dans « ${FILE} » (plan_testeur.jpg).` }],
      },
    });

    expect(snapshot.analysis).toEqual({
      cadastralAnalysis: {
        documents: [
          { label: "Pièce jointe", url: "/pieces/plan.pdf" },
          { label: "Pièce jointe", url: URL },
        ],
        sources: ["Pièce jointe", "Pièce jointe", "Surface terrain"],
      },
      urbanPlanningAnalysis: {
        items: [
          { key: "document_servitude_Pièce jointe", detail: "Pièce jointe" },
          { key: "permit_0", detail: "Voir Pièce jointe, page 2." },
        ],
      },
      risks: [{ evidence: "Relevé dans « Pièce jointe » (Pièce jointe)." }],
    });
  });

  it("compare les libellés sans tenir compte du nombre d'espaces", () => {
    const snapshot = snapshotOf(
      [{ kind: "a", label: "PV  Testeur Jean.pdf" }],
      [{ source: "PV Testeur Jean.pdf · page 2", detail: "Lu dans PV Testeur  Jean.pdf hier." }],
    );

    expect(asRecord(asRecord(snapshot.analysis).urbanPlanningAnalysis).items).toEqual([
      { source: "Pièce jointe · page 2", detail: "Lu dans Pièce jointe hier." },
    ]);
  });

  it("remplace un libellé d'un seul mot quand il occupe toute une source, pas dans une phrase", () => {
    const snapshot = redactReportSnapshot({
      analysis: {
        cadastralAnalysis: {
          documents: [{ label: "Testeur", url: "https://example.test/pieces/testeur" }],
          sources: ["Testeur"],
          summary: "Le mot Testeur dans une phrase.",
        },
      },
    });

    expect(asRecord(snapshot.analysis).cadastralAnalysis).toEqual({
      documents: [{ label: "Pièce jointe", url: "https://example.test/pieces/testeur" }],
      sources: ["Pièce jointe"],
      summary: "Le mot Testeur dans une phrase.",
    });
  });

  it("laisse un texte sans fichier et les adresses inchangés", () => {
    const sale = {
      summary:
        "Le PDF est joint au format .pdf ; voir https://example.test/a/cahier.pdf pour le lire.",
      note: "Surface de 65.5 m², lot n° 3. Plan au cadastre.",
      sourceUrl: "/pieces/cahier.pdf",
      sourceUrls: ["https://example.test/M. Testeur.pdf"],
    };

    expect(redactReportSnapshot({ sale })).toEqual({ sale });
  });

  it("garde les adresses telles quelles et les textes sans nom de fichier", () => {
    const urls = [
      "https://example.test/pieces/M. Jean TESTEUR.pdf",
      "https://example.test/M.Testeur.pdf",
    ];
    const snapshot = redactReportSnapshot({
      sale: { sourceUrl: urls[0], source_url: urls[1], summary: "Occupé par la famille Testeur." },
      sourceTraceability: {
        entries: urls.map((url) => ({ kind: "judicial_document", label: "Cahier", url })),
      },
    });

    expect(snapshot.sale).toEqual({
      sourceUrl: urls[0],
      source_url: urls[1],
      summary: "Occupé par la famille.",
    });
    expect(asRecord(snapshot.sourceTraceability).entries).toEqual(
      urls.map((url, index) => ({
        id: `judicial_document-${index}`,
        kind: "judicial_document",
        label: "Cahier",
        url,
      })),
    );
  });
});
