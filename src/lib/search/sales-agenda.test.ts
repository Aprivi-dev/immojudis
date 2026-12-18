import { describe, expect, it } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";
import { agendaGroupCount, salesAgenda } from "./sales-agenda";

const NOW = new Date("2027-01-01T08:00:00Z");
const NO_REVIEW = { aiReviewStatus: "disabled" } as const;

function sale(id: string, sale_date: string | null): AuctionSale {
  return { id, sale_date } as unknown as AuctionSale;
}

const summary = (groups: ReturnType<typeof salesAgenda>) =>
  groups.map(({ key, day, label, sales }) => ({ key, day, label, ids: sales.map(({ id }) => id) }));

function blockedDate(saleId: string): AiReviewProjectionReadModel {
  return {
    auction_sale_id: saleId,
    field_key: "sale.sale_date",
    review_state: "unresolved",
    citation_status: "not_required",
    is_publishable: false,
    source_name: "AGRASC",
    source_url: "https://a.fr/1",
  } as AiReviewProjectionReadModel;
}

describe("salesAgenda : les ventes d'une page regroupées par jour de vente", () => {
  it("prend le jour à Paris : 22 h 30 UTC est encore le même jour l'hiver, déjà le lendemain l'été", () => {
    const groups = salesAgenda(
      [sale("hiver", "2027-01-15T22:30:00Z"), sale("ete", "2027-07-15T22:30:00Z")],
      NO_REVIEW,
      NOW,
    );
    expect(summary(groups)).toEqual([
      { key: "2027-01-15", day: "2027-01-15", label: "vendredi 15 janvier 2027", ids: ["hiver"] },
      { key: "2027-07-16", day: "2027-07-16", label: "vendredi 16 juillet 2027", ids: ["ete"] },
    ]);
  });

  it("range les jours dans l'ordre croissant quel que soit l'ordre reçu, chaque jour dans l'ordre reçu", () => {
    const groups = salesAgenda(
      [
        sale("b2", "2027-01-03T14:00:00Z"),
        sale("a", "2027-01-01T09:00:00Z"),
        sale("b1", "2027-01-03T09:00:00Z"),
        sale("c", "2027-02-10T09:00:00Z"),
      ],
      NO_REVIEW,
      NOW,
    );
    expect(summary(groups).map(({ key, ids }) => [key, ids])).toEqual([
      ["2027-01-01", ["a"]],
      ["2027-01-03", ["b2", "b1"]],
      ["2027-02-10", ["c"]],
    ]);
    expect(groups[0].label).toBe("vendredi 1er janvier 2027");
  });

  it("met les ventes sans date (ou à la date illisible) en dernier, sous « Date à confirmer »", () => {
    const groups = salesAgenda(
      [sale("sans", null), sale("jour", "2027-01-05T09:00:00Z"), sale("illisible", "bientôt")],
      NO_REVIEW,
      NOW,
    );
    expect(summary(groups)).toEqual([
      { key: "2027-01-05", day: "2027-01-05", label: "mardi 5 janvier 2027", ids: ["jour"] },
      { key: "undated", day: null, label: "Date à confirmer", ids: ["sans", "illisible"] },
    ]);
  });

  it("met les ventes au jour passé en tête, sans dire leur date ; celle d'aujourd'hui garde son jour", () => {
    const groups = salesAgenda(
      [
        sale("aujourdhui", "2027-01-01T18:00:00Z"),
        sale("passee", "2026-12-20T09:00:00Z"),
        sale("hier-soir", "2026-12-31T22:30:00Z"),
      ],
      NO_REVIEW,
      NOW,
    );
    // 31 décembre, 22 h 30 UTC : 23 h 30 à Paris, la veille du 1er janvier.
    expect(summary(groups)).toEqual([
      { key: "past", day: null, label: "Date de vente passée", ids: ["passee", "hier-soir"] },
      {
        key: "2027-01-01",
        day: "2027-01-01",
        label: "vendredi 1er janvier 2027",
        ids: ["aujourdhui"],
      },
    ]);
  });

  it("une date retenue par la relecture IA va dans « Date à confirmer », jamais sous son jour", () => {
    const retained = sale("retenue", "2027-01-05T09:00:00Z");
    const groups = salesAgenda(
      [retained, sale("libre", "2027-01-05T10:00:00Z")],
      { aiReviewBySaleId: { retenue: [blockedDate("retenue")] }, aiReviewStatus: "ready" },
      NOW,
    );
    expect(summary(groups).map(({ key, ids }) => [key, ids])).toEqual([
      ["2027-01-05", ["libre"]],
      ["undated", ["retenue"]],
    ]);
    // La vente reste celle reçue : la ligne fait sa propre relecture.
    expect(groups[1].sales[0]).toBe(retained);
  });

  it("relecture en attente sans ligne, ou désactivée (visiteur, aperçu) : la date est prise telle quelle", () => {
    const sales = [sale("s", "2027-01-05T09:00:00Z")];
    expect(salesAgenda(sales, { aiReviewStatus: "loading" }, NOW)[0].key).toBe("2027-01-05");
    expect(salesAgenda(sales, { aiReviewStatus: "error" }, NOW)[0].key).toBe("2027-01-05");
    expect(
      salesAgenda(
        sales,
        { aiReviewBySaleId: { s: [blockedDate("s")] }, aiReviewStatus: "disabled" },
        NOW,
      )[0].key,
    ).toBe("2027-01-05");
  });

  it("ne rend aucun groupe pour une page vide", () => {
    expect(salesAgenda([], NO_REVIEW, NOW)).toEqual([]);
  });
});

describe("agendaGroupCount : le nombre de ventes après le titre du jour", () => {
  it("accorde le pluriel", () => {
    expect(agendaGroupCount(1, false)).toBe("1 vente");
    expect(agendaGroupCount(2, false)).toBe("2 ventes");
    expect(agendaGroupCount(24, false)).toBe("24 ventes");
  });

  it("dit « sur cette page » quand la recherche a plusieurs pages : le jour peut continuer à côté", () => {
    expect(agendaGroupCount(1, true)).toBe("1 vente sur cette page");
    expect(agendaGroupCount(3, true)).toBe("3 ventes sur cette page");
  });
});
