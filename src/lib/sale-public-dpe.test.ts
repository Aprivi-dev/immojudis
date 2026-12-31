import { describe, expect, it } from "vitest";
import type { DocumentReadingPoint } from "@/lib/document-reading";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { saleDpeDisplay, type PublicDpeMatch } from "@/lib/sale-public-dpe";

const SALE = { ...EXAMPLE_SALE, source_blocks: null, risks: [], documents_rich: [] };
const NOTHING = { saleClass: null, label: null, gap: null, publicData: null };
const found = (overrides: Partial<PublicDpeMatch> = {}) => ({
  extractedClass: null,
  match: {
    dpeClass: "E",
    establishedAt: "2025-05-10",
    surfaceM2: null,
    addressNumber: null,
    datasetUpdatedOn: "2026-12-14",
    ...overrides,
  } as PublicDpeMatch,
});
const reading = (titles: string[] = [], status: "completed" | "pending" = "completed") => ({
  access: "full" as const,
  status,
  generatedAt: null,
  partial: false,
  points: titles.map(
    (title): DocumentReadingPoint => ({
      theme: "diagnostics",
      importance: "info",
      title,
      explanation: null,
      quote: "",
      page: 3,
      document: null,
    }),
  ),
});

describe("DPE de la vente sur la fiche", () => {
  it("présente celui de l'ADEME comme une donnée publique, avec son numéro quand la vente en a plusieurs", () => {
    expect(saleDpeDisplay(SALE, found({ addressNumber: "14" }), reading())).toEqual({
      saleClass: null,
      label: "DPE E",
      gap: null,
      publicData: {
        origin: "Diagnostic du 10 mai 2025 rapproché par l’adresse (n° 14).",
        caution:
          "Donnée publique, non confirmée par l’annonce ni par les pièces. Elle peut concerner un autre logement à cette adresse. Source : ADEME, DPE Logements existants (depuis juillet 2021), données mises à jour le 14 décembre 2026, Licence Ouverte 2.0.",
        surface: null,
      },
    });
  });

  it("ne dit « ni par les pièces » que si elles ont été lues, et attend la réponse de la lecture", () => {
    const unread = saleDpeDisplay(SALE, found(), reading([], "pending"));
    expect(unread.publicData?.caution).toContain(
      "non confirmée par l’annonce ; aucune pièce de la vente n’a été lue.",
    );
    expect(saleDpeDisplay(SALE, found(), null)).toEqual(NOTHING);
  });

  it.each([
    ["la lecture des pièces", found(), reading(["DPE F"])],
    ["une pièce de la collecte", { ...found(), extractedClass: "F" as const }, reading()],
  ])("l'ADEME ne passe pas devant %s, et l'écart est dit", (_, facts, read) => {
    expect(saleDpeDisplay(SALE, facts, read)).toEqual({
      saleClass: "F",
      label: "DPE F, lu dans les pièces",
      gap: "Les pièces indiquent DPE F ; la base ADEME indique DPE E pour cette adresse.",
      publicData: null,
    });
  });

  it("n'ajoute rien quand la vente dit la même chose, ou qu'une réponse sur le DPE est déjà affichée", () => {
    expect(saleDpeDisplay(SALE, found(), reading(["DPE E"])).gap).toBeNull();
    const answered = { ...SALE, accepted_reply_facts: { energy: "DPE vierge." } };
    expect(saleDpeDisplay(answered, found(), reading())).toEqual(NOTHING);
  });
});
