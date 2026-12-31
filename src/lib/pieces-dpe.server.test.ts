import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const db = vi.hoisted(() => ({ tables: {} as Record<string, { data: unknown; error: unknown }> }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        in: () => Promise.resolve(db.tables[table]),
      };
      return query;
    },
  },
}));

import { readPiecesDpeClasses } from "./pieces-dpe.server";

const reading = (sale_id: string, title: string) => ({
  sale_id,
  status: "completed",
  points: [{ theme: "diagnostics", importance: "info", title, quote: title, page: 1 }],
});

describe("classe DPE des pièces, lue par vente", () => {
  beforeEach(() => {
    db.tables = {
      auction_sales: {
        data: [
          { id: "extracted", extracted_class: "D" },
          { id: "read", extracted_class: null },
          { id: "contradicted", extracted_class: "D" },
          { id: "silent", extracted_class: null },
        ],
        error: null,
      },
      auction_document_readings: {
        data: [reading("read", "DPE F"), reading("contradicted", "DPE E")],
        error: null,
      },
    };
  });

  it("réunit la classe extraite et la lecture, sans dépendre d'un DPE de l'ADEME", async () => {
    const classes = await readPiecesDpeClasses(["extracted", "read", "contradicted", "silent"]);
    expect([...classes]).toEqual([
      ["extracted", "D"],
      ["read", "F"],
    ]);
  });

  it.each(["auction_sales", "auction_document_readings"])(
    "lève l'erreur de %s : jamais « aucune classe »",
    async (table) => {
      db.tables[table] = { data: null, error: new Error("indisponible") };
      await expect(readPiecesDpeClasses(["read"])).rejects.toThrow("indisponible");
    },
  );
});
