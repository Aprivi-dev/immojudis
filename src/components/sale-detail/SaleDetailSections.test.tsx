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

function renderDocuments(open: boolean) {
  return render(
    <ClosedForSaleProvider value={{ linked: true }}>
      <SaleDocumentsSection sale={closedSale} open={open} onOpenChange={() => undefined} locked />
    </ClosedForSaleProvider>,
  );
}

describe("SaleDocumentsSection, pièces fermées pour cette vente", () => {
  it("le dit dans le titre du bloc replié", () => {
    renderDocuments(false);
    const summary = document.querySelector("summary")!;
    expect(summary.textContent).toContain("Fermé pour cette vente.");
  });

  it("ne le dit qu'une fois une fois le bloc déplié, avec le lien vers la carte", () => {
    renderDocuments(true);
    const region = screen.getByRole("region", { name: "Liste des pièces" });
    expect(region.textContent?.match(/Fermé pour cette vente\./g)).toHaveLength(1);
    expect(document.querySelector("summary")!.textContent).not.toContain("Fermé");
    expect(screen.getByRole("link", { name: "Voir comment l’ouvrir" }).getAttribute("href")).toBe(
      "#debloquer",
    );
  });
});
