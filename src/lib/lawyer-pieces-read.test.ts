import { describe, expect, it, vi } from "vitest";
import {
  LawyerPiecesReadError,
  fetchLawyerPieces,
  lawyerPieceMention,
  parseLawyerFactPages,
  parseLawyerPieces,
  warnLawyerPiecesFailure,
} from "./lawyer-pieces-read";
import { withLawyerPieces } from "./lawyer-pieces";
import type { DocumentFactSource } from "./types";

describe("pièces transmises par l'avocat poursuivant : la mention", () => {
  it("nomme la pièce, l'avocat poursuivant, le jour de réception et le nombre de pages", () => {
    expect(lawyerPieceMention("cahier_conditions_vente", "2026-11-13", 48)).toBe(
      "Cahier des conditions de vente transmis par l’avocat poursuivant le 13/11/2026 (48 pages)",
    );
    expect(lawyerPieceMention("conditions_vente", "2026-11-01", 1)).toBe(
      "Conditions de vente transmises par l’avocat poursuivant le 01/11/2026 (1 page)",
    );
    expect(lawyerPieceMention(null, "2026-11-13", null)).toBe(
      "Pièce transmise par l’avocat poursuivant le 13/11/2026",
    );
  });

  it("garde les lignes du contrat et ignore les autres, sans jamais inventer de type", () => {
    expect(
      parseLawyerPieces([
        { document_type: "cahier_conditions_vente", received_on: "2026-11-13", page_count: 48 },
        { document_type: "pv_huissier", received_on: "2026-11-14", page_count: 12 },
        { document_type: null, received_on: "2026-11-15", page_count: 0 },
        { document_type: "toString", received_on: "2026-11-16", page_count: 2.5 },
        { document_type: "cahier_conditions_vente", received_on: "13/11/2026", page_count: 48 },
        { document_type: "cahier_conditions_vente" },
        null,
        "ligne",
      ]),
    ).toEqual([
      {
        documentType: "cahier_conditions_vente",
        receivedOn: "2026-11-13",
        pageCount: 48,
        mention:
          "Cahier des conditions de vente transmis par l’avocat poursuivant le 13/11/2026 (48 pages)",
      },
      // Un type hors de la liste des mentions (la base ne le rend pas) devient « une pièce ».
      {
        documentType: null,
        receivedOn: "2026-11-14",
        pageCount: 12,
        mention: "Pièce transmise par l’avocat poursuivant le 14/11/2026 (12 pages)",
      },
      {
        documentType: null,
        receivedOn: "2026-11-15",
        pageCount: null,
        mention: "Pièce transmise par l’avocat poursuivant le 15/11/2026",
      },
      {
        documentType: null,
        receivedOn: "2026-11-16",
        pageCount: null,
        mention: "Pièce transmise par l’avocat poursuivant le 16/11/2026",
      },
    ]);
    expect(parseLawyerPieces(null)).toEqual([]);
    expect(parseLawyerPieces({ document_type: "cahier_conditions_vente" })).toEqual([]);
  });
});

describe("pages des valeurs transmises par l'avocat dans une pièce", () => {
  it("nomme la pièce comme l'avocat l'a transmise, sans lien vers le fichier", () => {
    expect(
      parseLawyerFactPages([
        {
          fact_key: "app_surface_m2",
          document_type: "cahier_conditions_vente",
          page_number: 12,
          document_key: "a".repeat(64),
        },
        { fact_key: "land_surface_m2", document_type: null, page_number: 3 },
        { fact_key: "surface_m2", document_type: "cahier_conditions_vente", page_number: 4 },
        { fact_key: "rooms_count", document_type: "cahier_conditions_vente", page_number: 0 },
      ]),
    ).toEqual([
      {
        key: "app_surface_m2",
        documentType: "cahier_conditions_vente",
        documentLabel: "Cahier des conditions",
        page: 12,
        documentKey: null,
        transmittedPiece: "le cahier des conditions de vente transmis par l’avocat",
      },
      {
        key: "land_surface_m2",
        documentType: null,
        documentLabel: null,
        page: 3,
        documentKey: null,
        transmittedPiece: "une pièce transmise par l’avocat",
      },
    ]);
  });
});

describe("lecture des deux fonctions", () => {
  it("lit les pièces et les pages de la vente, en parallèle", async () => {
    const rpc = vi.fn(async (fn: string) =>
      fn === "get_sale_lawyer_pieces"
        ? {
            data: [
              {
                document_type: "cahier_conditions_vente",
                received_on: "2026-11-13",
                page_count: 48,
              },
            ],
            error: null,
          }
        : {
            data: [
              {
                fact_key: "app_surface_m2",
                document_type: "cahier_conditions_vente",
                page_number: 12,
              },
            ],
            error: null,
          },
    );
    const result = await fetchLawyerPieces({ rpc }, "sale-1");
    expect(rpc).toHaveBeenCalledWith("get_sale_lawyer_pieces", { p_sale_id: "sale-1" });
    expect(rpc).toHaveBeenCalledWith("get_sale_lawyer_fact_pages", { p_sale_id: "sale-1" });
    expect(result.pieces).toHaveLength(1);
    expect(result.facts).toMatchObject([{ key: "app_surface_m2", page: 12, documentKey: null }]);
  });

  it("lève une erreur au code seul, jamais « aucune pièce »", async () => {
    await expect(
      fetchLawyerPieces(
        {
          rpc: async () => ({ data: null, error: { code: "42501", message: "permission denied" } }),
        },
        "sale-1",
      ),
    ).rejects.toEqual(new LawyerPiecesReadError("42501"));
    await expect(
      fetchLawyerPieces(
        {
          rpc: () => {
            throw new Error("offline");
          },
        },
        "sale-1",
      ),
    ).rejects.toEqual(new LawyerPiecesReadError("network"));

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    warnLawyerPiecesFailure(new LawyerPiecesReadError("42501"));
    expect(JSON.parse(String(warn.mock.calls[0][0]))).toEqual({
      scope: "sale-lawyer-pieces",
      level: "warn",
      event: "rpc_failed",
      code: "42501",
    });
    warn.mockRestore();
  });
});

describe("la vente avec ses pièces", () => {
  const sale: { id: string; document_fact_sources?: DocumentFactSource[] } = { id: "sale-1" };

  it("reste le même objet sans pièce ni page", () => {
    expect(withLawyerPieces(sale, undefined)).toBe(sale);
    expect(withLawyerPieces(sale, { pieces: [], facts: [] })).toBe(sale);
  });

  it("porte les pièces et ajoute les pages aux mentions « relevée dans »", () => {
    const reading = {
      key: "rooms_count" as const,
      documentType: null,
      documentLabel: null,
      page: 2,
      documentKey: null,
    };
    const page = { ...reading, key: "app_surface_m2" as const, transmittedPiece: "une pièce" };
    const piece = {
      documentType: null,
      receivedOn: "2026-11-13",
      pageCount: null,
      mention: "Pièce transmise par l’avocat poursuivant le 13/11/2026",
    };
    expect(
      withLawyerPieces(
        { ...sale, document_fact_sources: [reading] },
        { pieces: [piece], facts: [page] },
      ),
    ).toEqual({ ...sale, lawyer_pieces: [piece], document_fact_sources: [reading, page] });
  });
});
