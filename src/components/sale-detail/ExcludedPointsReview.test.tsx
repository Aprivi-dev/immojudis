// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saleForAiReviewDisplay } from "@/lib/ai-review-display";
import {
  getAiReviewFieldResult,
  type AiReviewFieldKey,
  type AiReviewProjectionReadModel,
} from "@/lib/ai-review-guard";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { ExcludedPoint } from "@/lib/excluded-points-list";
import type { AuctionSale, SaleRisk } from "@/lib/types";
import { ExcludedPointsReview } from "./ExcludedPointsReview";

const NOTE =
  "Ce bilan rapproche vos choix de ce que nous avons relevé automatiquement dans l’annonce et les pièces. Il peut être incomplet et ne dit pas si la vente est intéressante : vérifiez les pièces avec votre avocat.";

const risk = (risk_label: string, severity: number): SaleRisk => ({
  risk_type: risk_label,
  risk_label,
  severity,
  evidence: null,
});

/** Saisie immobilière, bien libre, une servitude relevée, deux visites à venir (audience du 15/10/2026). */
const SALE: AuctionSale = {
  ...EXAMPLE_SALE,
  occupancy_status: "vacant",
  risks: [risk("servitude", 2)],
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-01T10:00:00+02:00"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Une ligne de la relecture IA qui met ce champ en cours de vérification. */
const blockedRow = (field_key: AiReviewFieldKey): AiReviewProjectionReadModel => ({
  auction_sale_id: SALE.id,
  field_key,
  review_state: "unverified",
  citation_status: "unverified",
  is_publishable: false,
  source_name: null,
  source_url: null,
});

/** Le bilan tel que la fiche le construit quand la relecture IA bloque ce champ. */
function renderWithBlockedField(points: ExcludedPoint[], fieldKey: AiReviewFieldKey) {
  const projections = [blockedRow(fieldKey)];
  const blocked = (key: AiReviewFieldKey) =>
    getAiReviewFieldResult(projections, key, "ready").blocked;
  render(
    <ExcludedPointsReview
      points={points}
      sale={saleForAiReviewDisplay(SALE, projections, "ready")}
      dateBlocked={blocked("sale.sale_date")}
      occupancyBlocked={blocked("property.occupancy_status")}
    />,
  );
}

const rows = () =>
  within(screen.getByRole("list"))
    .getAllByRole("listitem")
    .map((item) => [
      item.querySelector("strong")?.textContent,
      item.querySelector("span")?.textContent,
    ]);

describe("ExcludedPointsReview", () => {
  it("donne, pour chaque point coché et dans l'ordre de la liste, son état et sa raison", () => {
    render(
      <ExcludedPointsReview
        points={["easement", "no_visit", "occupied", "judicial_partition"]}
        sale={SALE}
        dateBlocked={false}
        occupancyBlocked={false}
      />,
    );
    expect(screen.getByRole("heading", { level: 3, name: "Mes points à écarter" })).toBeTruthy();
    expect(rows()).toEqual([
      ["Bien occupé", "Compatible avec vos choix : Bien libre selon l’annonce"],
      [
        "Licitation",
        "Inconnu : Type de vente relevé (Saisie immobilière) ; une licitation n’est pas exclue",
      ],
      ["Aucune visite annoncée", "Compatible avec vos choix : Visite à venir annoncée"],
      ["Servitude", "Contraire à vos choix : Servitude mentionnée"],
    ]);
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Modifier mes points à écarter" }).getAttribute("href"),
    ).toBe("/compte#points-a-ecarter");
  });

  it("ne donne ni score ni total, ni avis sur la vente", () => {
    const { container } = render(
      <ExcludedPointsReview
        points={["occupied", "rented", "easement", "asbestos"]}
        sale={SALE}
        dateBlocked={false}
        occupancyBlocked={false}
      />,
    );
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/\d+\s*(?:sur|\/)\s*\d+/);
    expect(text).not.toMatch(
      /conseil|recommand|garanti|décote|bonne affaire|à éviter|idéal|critères éliminatoires/i,
    );
  });

  it.each<[string, ExcludedPoint, AiReviewFieldKey, string]>([
    ["date", "no_visit", "sale.sale_date", "Aucune visite annoncée"],
    ["occupation", "occupied", "property.occupancy_status", "Bien occupé"],
  ])("%s en cours de vérification : donnée non disponible", (_field, point, fieldKey, label) => {
    renderWithBlockedField([point], fieldKey);
    expect(rows()).toEqual([[label, "Inconnu : Donnée non disponible"]]);
  });
});
