import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeRow } from "@/test/fake-supabase";
import { storedFindingRow, storedProof } from "@/test/document-findings-cases";

const mocks = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return mocks.client;
  },
}));

import { FINDINGS_RULE_VERSION, withDocumentFindings } from "./document-findings.server";

const SALE_URL = "https://annonces.example.test/vente-1";
const TEXT_DATE = "2026-12-20T08:00:00.123456+00:00";
const NOW = new Date("2027-01-02T10:00:00Z");
const reading = {
  access: "full" as const,
  status: "completed" as const,
  generatedAt: null,
  partial: false,
  points: [],
};

type Options = Parameters<typeof createFakeSupabase>[1];

function read(tables: Record<string, FakeRow[]> = {}, options?: Options) {
  mocks.client = createFakeSupabase(
    {
      auction_sale_document_findings: [stored()],
      auction_sales: [
        { id: "sale-1", source_url: SALE_URL, source_urls: [], sale_date: "2027-03-10T13:00:00Z" },
      ],
      auction_extractions: [
        { id: "x", source_url: SALE_URL, provider: "pdf_text", updated_at: TEXT_DATE },
      ],
      document_reading_exclusions: [],
      ...tables,
    },
    options,
  ).client;
  return withDocumentFindings("sale-1", reading, NOW);
}

const stored = (overrides: FakeRow = {}): FakeRow => ({
  sale_id: "sale-1",
  rule_version: "document-findings-1",
  texts_updated_at: TEXT_DATE,
  findings: [
    storedFindingRow("termites", "absent", {
      proofs: [storedProof("Aucun indice.", { document_date: "2026-08-15" })],
    }),
  ],
  ...overrides,
});

describe("withDocumentFindings", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  it("ajoute les constats, l'âge des pièces compté au jour de la vente", async () => {
    const { findings } = await read();
    expect(findings).toHaveLength(1);
    expect(findings?.[0]).toMatchObject({ subject: "termites", state: "to_check" });
    expect(findings?.[0].title).toContain("avant la vente");
  });

  it("compte l'âge au jour même quand la date enregistrée est passée", async () => {
    const { findings } = await read({
      auction_sales: [
        { id: "sale-1", source_url: SALE_URL, source_urls: [], sale_date: "2026-12-01T13:00:00Z" },
      ],
    });
    expect(findings?.[0].state).toBe("absent");
  });

  it("montre les constats d'une vente sans pièce, lue sur sa seule annonce", async () => {
    const { findings } = await read({
      auction_sale_document_findings: [stored({ texts_updated_at: null })],
      auction_extractions: [],
    });
    expect(findings).toHaveLength(1);
  });

  const missingTable = {
    data: null,
    count: null,
    error: { code: "PGRST205", message: "table absente" },
  };
  it.each<[string, Record<string, FakeRow[]>, Options?]>([
    ["ligne absente", { auction_sale_document_findings: [] }],
    ["pas de constat", { auction_sale_document_findings: [stored({ findings: null })] }],
    ["forme inattendue", { auction_sale_document_findings: [stored({ findings: { a: 1 } })] }],
    ["liste vide", { auction_sale_document_findings: [stored({ findings: [] })] }],
    ["autre version", { auction_sale_document_findings: [stored({ rule_version: "" })] }],
    [
      "texte des pièces changé depuis",
      { auction_sale_document_findings: [stored({ texts_updated_at: "2026-11-01T08:00:00Z" })] },
    ],
    [
      "pièces arrivées après la lecture de la seule annonce",
      { auction_sale_document_findings: [stored({ texts_updated_at: null })] },
    ],
    ["texte des pièces disparu", { auction_extractions: [] }],
    ["vente exclue", { document_reading_exclusions: [{ source_url: SALE_URL }] }],
    ["vente introuvable", { auction_sales: [] }],
    ["table absente", {}, { results: { auction_sale_document_findings: missingTable } }],
    ["exclusions illisibles", {}, { results: { document_reading_exclusions: missingTable } }],
  ])("%s : la lecture est rendue telle quelle", async (_, tables, options) => {
    expect(await read(tables, options)).toBe(reading);
  });
});

it("la version montrée est celle que le pipeline écrit", () => {
  const python = readFileSync(
    join(process.cwd(), "services/data-pipeline/src/document_findings_ai.py"),
    "utf8",
  );
  expect(python).toContain(`\nREADING_VERSION = "${FINDINGS_RULE_VERSION}"\n`);
});
