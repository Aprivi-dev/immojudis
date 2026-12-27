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
