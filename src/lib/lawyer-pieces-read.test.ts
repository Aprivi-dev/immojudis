import { describe, expect, it, vi } from "vitest";
import {
  acceptedReplyFactSentence,
  LawyerPiecesReadError,
  fetchLawyerPieces,
  lawyerPieceMention,
  parseAcceptedReplyFacts,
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

describe("visite et DPE acceptés par une personne", () => {
  const CONFIRM =
    "À confirmer dans le cahier des conditions de vente, comme toute donnée de la fiche.";
  const visit = {
    fact_key: "visit_information",
    value: "le 06/10/2026 à 14 h.",
    received_on: "2026-09-13",
    sender_type: "lawyer",
    document_type: null,
    page_number: null,
  };

  it("dit le texte, la source et le jour, et ignore une ligne hors contrat", () => {
    expect(
      parseAcceptedReplyFacts([
        visit,
        {
          fact_key: "energy_diagnostics",
          value: "DPE F",
          received_on: "2026-09-14",
          sender_type: null,
        },
        { fact_key: "surface_m2", value: "84", received_on: "2026-09-14", sender_type: "lawyer" },
        { fact_key: "energy_diagnostics", value: "", received_on: "2026-09-15" },
        { fact_key: "visit_information", value: "hier", received_on: "hier" },
        null,
      ]),
    ).toEqual({
      visit: `Visite : le 06/10/2026 à 14 h. Source : avocat poursuivant, message du 13/09/2026. ${CONFIRM}`,
      energy: `DPE F. Source : réponse reçue le 14/09/2026. ${CONFIRM}`,
    });
    expect(parseAcceptedReplyFacts(null)).toEqual({});
  });

  it("dit la pièce et la page d'une valeur lue dans une pièce", () => {
    const inPiece = { ...visit, document_type: "cahier_conditions_vente", page_number: 3 };
    expect(acceptedReplyFactSentence(inPiece)).toBe(
      `Visite : le 06/10/2026 à 14 h. Source : le cahier des conditions de vente transmis par l’avocat poursuivant le 13/09/2026, page 3. ${CONFIRM}`,
    );
    expect(
      acceptedReplyFactSentence({ ...inPiece, document_type: null, sender_type: null }),
    ).toContain("Source : une pièce transmise avec une réponse reçue le 13/09/2026, page 3.");
  });

  it("dit la qualité du professionnel, et garde chaque visite publiée sans relecture", () => {
    expect(
      acceptedReplyFactSentence({ ...visit, sender_type: "state_service", page_number: 2 }),
    ).toContain("transmise par le service de l’État le 13/09/2026, page 2.");
    const slots = (day: string) => `le ${day} à 10 h, à confirmer auprès du contact`;
    expect(
      parseAcceptedReplyFacts([
        { ...visit, value: slots("12/03/2027"), sender_type: "notary" },
        { ...visit, value: slots("19/03/2027"), sender_type: "notary" },
      ]).visit,
    ).toBe(
      ["12/03/2027", "19/03/2027"]
        .map(
          (day) =>
            `Visite : ${slots(day)}. Source : notaire, message du 13/09/2026. À confirmer dans le cahier des charges, comme toute donnée de la fiche.`,
        )
        .join(" "),
    );
  });

  it("est portée par la vente, même sans pièce", () => {
    const accepted = { energy: "DPE F. Source : réponse reçue le 14/09/2026." };
    expect(
      withLawyerPieces({ document_fact_sources: [] }, { pieces: [], facts: [], accepted }),
    ).toMatchObject({
      accepted_reply_facts: accepted,
    });
  });
});

describe("la vente avec ses pièces", () => {
  const sale: { id: string; document_fact_sources?: DocumentFactSource[] } = { id: "sale-1" };

  it("reste le même objet sans pièce ni page", () => {
    expect(withLawyerPieces(sale, undefined)).toBe(sale);
    expect(withLawyerPieces(sale, { pieces: [], facts: [], accepted: {} })).toBe(sale);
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
        { pieces: [piece], facts: [page], accepted: {} },
      ),
    ).toEqual({
      ...sale,
      lawyer_pieces: [piece],
      accepted_reply_facts: {},
      document_fact_sources: [reading, page],
    });
  });
});
