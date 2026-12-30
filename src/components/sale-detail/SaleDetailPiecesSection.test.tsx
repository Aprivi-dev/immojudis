// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { AuctionSale } from "@/lib/types";
import { SaleDetailPiecesSection } from "./SaleDetailPiecesSection";

vi.mock("@/components/sale-detail/DocumentReadingSection", () => ({
  DocumentReadingSection: () => null,
}));
vi.mock("@/components/sale-detail/ListingGapsSection", () => ({ ListingGapsSection: () => null }));
vi.mock("@/components/sale-detail/DossierQuestionSection", () => ({
  DossierQuestionSection: () => null,
}));

afterEach(cleanup);

function renderSection(values: Partial<AuctionSale>, locked = true) {
  return render(
    <SaleDetailPiecesSection
      saleId="sale-1"
      sale={{ ...EXAMPLE_SALE, sale_procedure: null, source_blocks: null, ...values }}
      locked={locked}
      force={false}
      readingEnabled={false}
      access={locked ? "discovery" : "unlocked"}
      userKey={undefined}
    />,
  );
}

const section = () => document.getElementById("pieces")!;
/** La liste des pièces, sous ce qui dit où consulter le cahier. */
const list = () => screen.getByRole("region", { name: "Liste des pièces" });
/** Ce qui se lit sans ouvrir le bloc. */
const conclusion = () => section().querySelector("summary")?.textContent;

/**
 * Cible du lien « Où consulter le cahier » de la fiche des comptes : la même ligne que la fiche publique, avant la
 * liste des pièces (relecture de code et juridique-rgpd du 14/11/2026).
 */
describe("SaleDetailPiecesSection : où consulter le cahier", () => {
  it("saisie immobilière confirmée : greffe du juge de l'exécution ou avocat du créancier poursuivant", () => {
    renderSection({
      sale_venue_type: "tribunal",
      sale_legal_framework: "judicial_seizure",
      sale_verification_status: "verified",
    });
    expect(section().textContent).toContain(
      "Cahier des conditions de vente : Consultable au greffe du juge de l’exécution du tribunal judiciaire ou au cabinet de l’avocat du créancier poursuivant",
    );
    expect(
      screen.getByText(/Consultable au greffe/).compareDocumentPosition(list()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("type de vente non confirmé : l'avis de vente", () => {
    renderSection({ sale_venue_type: "tribunal", sale_verification_status: "pending" });
    expect(section().textContent).toContain(
      "Cahier des conditions de vente : Le lieu de consultation figure dans l’avis de vente.",
    );
  });

  it("pièces transmises par l'avocat poursuivant : mentionnées sans fichier, avant la liste des pièces", () => {
    renderSection({
      lawyer_pieces: [
        {
          documentType: "cahier_conditions_vente",
          receivedOn: "2026-11-13",
          pageCount: 48,
          mention:
            "Cahier des conditions de vente transmis par l’avocat poursuivant le 13/11/2026 (48 pages)",
        },
      ],
    });
    const pieces = screen.getByTestId("lawyer-pieces");
    expect(pieces.textContent).toContain(
      "Cahier des conditions de vente transmis par l’avocat poursuivant le 13/11/2026 (48 pages).",
    );
    expect(pieces.textContent).toContain("Le fichier n’est pas diffusé");
    expect(pieces.querySelector("a")).toBeNull();
    expect(pieces.compareDocumentPosition(list()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("aucune pièce transmise par l'avocat : aucune mention", () => {
    renderSection({});
    expect(screen.queryByTestId("lawyer-pieces")).toBeNull();
  });

  it("vente notariale confirmée : aucune ligne", () => {
    renderSection({
      sale_venue_type: "notary",
      sale_legal_framework: "voluntary_notarial",
      sale_verification_status: "verified",
    });
    expect(section().textContent).not.toContain("Cahier des conditions de vente :");
  });
});

describe("SaleDetailPiecesSection : ce que dit le bloc replié", () => {
  it("pièces reçues par le compte : leur nombre", () => {
    renderSection({}, false);
    const count = list().querySelectorAll("li").length;
    expect(count).toBeGreaterThan(1);
    expect(section()).toHaveProperty("open", false);
    expect(conclusion()).toContain(`${count} pièces, leur lecture et les écarts avec l’annonce`);
  });

  // La base ne donne pas les pièces à ce compte : un nombre serait faux.
  it("pièces fermées pour ce compte : le bloc le dit, sans leur nombre", () => {
    renderSection({ documents: [], documents_rich: [], document_count: 3 });
    expect(conclusion()).toBe("Les piècesFermé pour cette vente.");
  });

  it("annonce sans pièce : le dit", () => {
    renderSection({ documents: [], documents_rich: [], document_count: 0 }, false);
    expect(conclusion()).toBe("Les piècesAucune pièce attachée à cette annonce");
  });
});
