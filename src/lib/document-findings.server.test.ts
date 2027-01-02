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
      auction_sale_current_document_findings: [stored()],
      auction_sales: [{ id: "sale-1", sale_date: "2027-03-10T13:00:00Z" }],
      ...tables,
    },
    options,
  ).client;
  return withDocumentFindings("sale-1", reading, NOW);
}

const stored = (overrides: FakeRow = {}): FakeRow => ({
  sale_id: "sale-1",
  rule_version: "document-findings-1",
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
      auction_sales: [{ id: "sale-1", sale_date: "2026-12-01T13:00:00Z" }],
    });
    expect(findings?.[0].state).toBe("absent");
  });

  const missing = {
    data: null,
    count: null,
    error: { code: "PGRST205", message: "vue absente" },
  };
  it.each<[string, Record<string, FakeRow[]>, Options?]>([
    ["aucune ligne en vigueur", { auction_sale_current_document_findings: [] }],
    [
      "forme inattendue",
      { auction_sale_current_document_findings: [stored({ findings: { a: 1 } })] },
    ],
    ["liste vide", { auction_sale_current_document_findings: [stored({ findings: [] })] }],
    ["autre version", { auction_sale_current_document_findings: [stored({ rule_version: "" })] }],
    ["vente introuvable", { auction_sales: [] }],
    ["vue absente", {}, { results: { auction_sale_current_document_findings: missing } }],
    ["vente illisible", {}, { results: { auction_sales: missing } }],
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
