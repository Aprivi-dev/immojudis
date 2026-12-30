// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { AuctionSale } from "@/lib/types";
import { ClosedForSaleProvider } from "./UnlockCallToAction";
import { SaleDocumentsSection } from "./SaleDetailSections";

vi.mock("@/components/DocumentsList", () => ({ DocumentsList: () => <p>Pièces du dossier</p> }));
vi.mock("@/components/LawyerReferralButton", () => ({ LawyerReferralButton: () => null }));

afterEach(cleanup);

// Une vente fermée pour ce compte : des pièces existent, aucune n'est transmise à la fiche.
const closedSale = {
  ...EXAMPLE_SALE,
  sale_procedure: null,
  source_blocks: null,
  documents: [],
  documents_rich: [],
  document_count: 3,
} as AuctionSale;

describe("SaleDocumentsSection, pièces fermées pour cette vente", () => {
  // Le bloc replié qui porte la liste le dit aussi : `SaleDetailPiecesSection.test.tsx`.
  it("le dit une fois, avec le lien vers la carte, sans dire leur nombre", () => {
    render(
      <ClosedForSaleProvider value={{ linked: true }}>
        <SaleDocumentsSection sale={closedSale} locked />
      </ClosedForSaleProvider>,
    );
    const region = screen.getByRole("region", { name: "Liste des pièces" });
    expect(region.textContent?.match(/Fermé pour cette vente\./g)).toHaveLength(1);
    expect(region.textContent).not.toMatch(/\d/);
    expect(screen.getByRole("link", { name: "Voir comment l’ouvrir" }).getAttribute("href")).toBe(
      "#debloquer",
    );
  });
});
