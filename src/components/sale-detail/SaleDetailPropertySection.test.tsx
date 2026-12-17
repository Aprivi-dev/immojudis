// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiReviewFieldKey, AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import { EXAMPLE_SALE } from "@/lib/example-sale";

// Seul le bilan « Mes points à écarter » compte ici : il affiche ce qu'il reçoit de la section. Les
// autres blocs, qui lisent la vente ou le réseau, sont remplacés par du vide.
vi.mock("@/components/sale-detail/ExcludedPointsReviewLazy", () => ({
  ExcludedPointsReviewLazy: ({
    dateBlocked,
    occupancyBlocked,
  }: {
    dateBlocked: boolean;
    occupancyBlocked: boolean;
  }) => <p>{`date bloquée : ${dateBlocked} ; occupation bloquée : ${occupancyBlocked}`}</p>,
}));
vi.mock("@/components/sale-detail/ListingPreparation", () => ({
  ListingChecks: () => null,
  ListingPreparation: () => null,
}));
vi.mock("@/components/sale-detail/ListingCharacteristics", () => ({
  ListingCharacteristics: () => null,
}));
vi.mock("@/components/sale-detail/SaleListing", () => ({
  ListingDescription: () => null,
  ListingLocation: () => null,
}));
vi.mock("@/components/sale-detail/DocumentReadingSection", () => ({
  DocumentReadingHighlights: () => null,
}));

import { SaleDetailPropertySection } from "./SaleDetailPropertySection";

/** Une valeur de la vente que la relecture n'a pas pu confirmer. */
function blockedProjection(fieldKey: AiReviewFieldKey): AiReviewProjectionReadModel {
  return {
    auction_sale_id: EXAMPLE_SALE.id,
    field_key: fieldKey,
    review_state: "unresolved",
    citation_status: "unverified",
    is_publishable: false,
    source_name: null,
    source_url: null,
  };
}

function renderSection(blocked: AiReviewFieldKey[]) {
  render(
    <SaleDetailPropertySection
      saleId={EXAMPLE_SALE.id}
      displaySale={EXAMPLE_SALE}
      access="analysis"
      fullData
      publicDemo={false}
      userId="user-1"
      authLoading={false}
      pepite={null}
      signupHref={null}
      heroCeiling={null}
      startingPrice={null}
      isTribunalSale={false}
      preparation={{ href: "#calcul", label: "Calculer mon plafond" }}
      factReliabilities={null}
      aiReviewProjections={blocked.map(blockedProjection)}
      aiReviewStatus="ready"
    />,
  );
}

afterEach(cleanup);

describe("SaleDetailPropertySection : valeurs non confirmées transmises au bilan", () => {
  it("transmet une date de vente non confirmée comme date bloquée, et elle seule", () => {
    renderSection(["sale.sale_date"]);
    expect(screen.getByText("date bloquée : true ; occupation bloquée : false")).toBeTruthy();
  });

  it("transmet une occupation non confirmée comme occupation bloquée, et elle seule", () => {
    renderSection(["property.occupancy_status"]);
    expect(screen.getByText("date bloquée : false ; occupation bloquée : true")).toBeTruthy();
  });
});
