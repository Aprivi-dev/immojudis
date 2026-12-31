import { describe, expect, it, vi } from "vitest";

const rows = [
  {
    signal_key: "servitude_pdf",
    signal_kind: "servitude",
    source_kind: "pdf",
    excerpt: "Servitude de passage consentie à Monsieur Jean TESTEUR.",
    document_url: "https://example.test/pieces/cahier.pdf",
    document_label: "Cahier des conditions de vente",
  },
  {
    signal_key: "servitude_document",
    signal_kind: "servitude",
    source_kind: "document",
    source_name: "PV_TESTEUR_Jean.pdf",
    excerpt: "pv PV_TESTEUR_Jean.pdf",
    document_url: "https://example.test/pieces/PV_TESTEUR_Jean.pdf",
    document_label: "PV_TESTEUR_Jean.pdf",
    document_type: "pv",
  },
  {
    signal_key: "zoning_risk",
    signal_kind: "zoning",
    source_kind: "risk",
    excerpt: "Risques physiques: risk_type: x",
  },
];

vi.mock("server-only", () => ({}));
vi.mock("@/integrations/supabase/client.server", () => {
  const query = {
    select: () => query,
    eq: () => query,
    order: () => query,
    limit: async () => ({ data: rows, error: null }),
  };
  return { supabaseAdmin: { from: () => query } };
});

describe("getUrbanPlanningSignals", () => {
  it("leaves out the signals built from the pipeline's risk notes", async () => {
    const { getUrbanPlanningSignals } = await import("@/lib/property-report/repository");

    const signals = await getUrbanPlanningSignals("https://example.test/vente");

    expect(signals.map((signal) => signal.signalKey)).toEqual([
      "servitude_pdf",
      "servitude_document",
    ]);
  });

  it("applique le filtre des textes aux extraits et aux libellés de pièces", async () => {
    const { getUrbanPlanningSignals } = await import("@/lib/property-report/repository");

    const [pdf, document] = await getUrbanPlanningSignals("https://example.test/vente");

    expect(pdf.excerpt).toMatch(/^Servitude de passage/);
    expect(pdf.excerpt).not.toContain("TESTEUR");
    expect(pdf.documentLabel).toBe("Cahier des conditions de vente");
    expect(document.documentLabel).toBe("Pièce jointe");
    expect(document.sourceName).toBe("Pièce jointe");
    expect(document.excerpt).toBe("Pièce jointe");
    expect(document.documentUrl).toBe("https://example.test/pieces/PV_TESTEUR_Jean.pdf");
  });
});
