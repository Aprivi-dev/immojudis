// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiReviewFieldKey, AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import { EXAMPLE_SALE } from "@/lib/example-sale";

// Le bilan « Mes points à écarter » affiche ce qu'il reçoit de la partie.
vi.mock("@/components/sale-detail/ExcludedPointsReviewLazy", () => ({
  ExcludedPointsReviewLazy: ({
    dateBlocked,
    occupancyBlocked,
  }: {
    dateBlocked: boolean;
    occupancyBlocked: boolean;
  }) => <p>{`date bloquée : ${dateBlocked} ; occupation bloquée : ${occupancyBlocked}`}</p>,
}));

import { SALE_DATA_RELIABILITY_NOTE } from "@/lib/sale-data-reliability";
import { SaleDetailChecksSection } from "./SaleDetailChecksSection";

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

function renderSection(blocked: AiReviewFieldKey[] = []) {
  render(
    <SaleDetailChecksSection
      saleId={EXAMPLE_SALE.id}
      displaySale={EXAMPLE_SALE}
      access="analysis"
      publicDemo={false}
      userId="user-1"
      factReliabilities={null}
      aiReviewProjections={blocked.map(blockedProjection)}
      aiReviewStatus="ready"
    />,
  );
}

afterEach(cleanup);

describe("SaleDetailChecksSection : valeurs non confirmées transmises au bilan", () => {
  it("transmet une date de vente non confirmée comme date bloquée, et elle seule", () => {
    renderSection(["sale.sale_date"]);
    expect(screen.getByText("date bloquée : true ; occupation bloquée : false")).toBeTruthy();
  });

  it("transmet une occupation non confirmée comme occupation bloquée, et elle seule", () => {
    renderSection(["property.occupancy_status"]);
    expect(screen.getByText("date bloquée : false ; occupation bloquée : true")).toBeTruthy();
  });
});

describe("SaleDetailChecksSection : ce que valent les données", () => {
  it("dit qu'elles restent à confirmer dans les pièces officielles", () => {
    renderSection();
    expect(screen.getByText(SALE_DATA_RELIABILITY_NOTE)).toBeTruthy();
  });

  it("propose de signaler une erreur sur la fiche et sur le plafond, avec l'identifiant de la vente", () => {
    renderSection();
    for (const [name, rubrique] of [
      ["Signaler une erreur sur cette fiche", "fiche"],
      ["Signaler une erreur sur le plafond", "plafond"],
    ]) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(
        `/contact?sujet=erreur&vente=${EXAMPLE_SALE.id}&rubrique=${rubrique}`,
      );
    }
  });
});
