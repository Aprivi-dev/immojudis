// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FavoriteSale } from "@/lib/favorites";
import type { DescribedSaleChange } from "@/lib/sale-change-display";
import { FollowedSalesSummary } from "./FollowedSalesSummary";
import type { FollowedSales } from "./use-followed-sales";

afterEach(cleanup);

const favorite = (saleId: string, sale: Record<string, unknown> = {}) =>
  ({
    id: `fav-${saleId}`,
    saleId,
    favoritedAt: "2026-10-01T10:00:00Z",
    personalStatus: null,
    bidCeilingEur: null,
    bidCeilingSavedAt: null,
    sale: { id: saleId, city: "Lyon", sale_date: "2026-11-20T09:00:00Z", ...sale },
  }) as unknown as FavoriteSale;

function followed(overrides: Partial<FollowedSales> = {}): FollowedSales {
  return {
    favorites: null,
    todaySales: [],
    dossierBySaleId: new Map(),
    changes: null,
    lastChangeBySaleId: new Map(),
    alertNews: null,
    ...overrides,
  };
}

const caseTexts = () =>
  within(screen.getByRole("navigation", { name: "Votre suivi" }))
    .getAllByRole("link")
    .map((link) => [link.getAttribute("href"), link.textContent]);

describe("FollowedSalesSummary", () => {
  it("n'affiche rien tant qu'aucune donnée n'est lue : jamais de chiffre de remplacement", () => {
    const { container } = render(<FollowedSalesSummary followed={followed()} />);
    expect(container.innerHTML).toBe("");
  });

  it("n'affiche ni case à zéro, ni bandeau quand tout est à zéro", () => {
    const zeros = {
      favorites: [],
      changes: [],
      alertNews: { saleCount: 0, alertCount: 1, capped: false },
    };
    const { container, rerender } = render(<FollowedSalesSummary followed={followed(zeros)} />);
    expect(container.innerHTML).toBe("");
    rerender(
      <FollowedSalesSummary followed={followed({ ...zeros, favorites: [favorite("a")] })} />,
    );
    expect(caseTexts()).toEqual([["/favoris", "1 favorifavori"]]);
  });

  it("donne une case par donnée connue, chacune un lien", () => {
    const paris = favorite("sale-paris", {
      city: "Paris 8e",
      sale_date: "2026-11-06T11:00:00Z",
    });
    render(
      <FollowedSalesSummary
        followed={followed({
          favorites: [paris, favorite("b"), favorite("c")],
          todaySales: [paris],
          changes: [{} as DescribedSaleChange, {} as DescribedSaleChange],
          alertNews: { saleCount: 5, alertCount: 2, capped: false },
        })}
      />,
    );
    expect(caseTexts()).toEqual([
      ["/favoris", "3 favorisfavoris"],
      ["/sales/sale-paris", "1 aujourd’hui, 12 h 00favori aujourd’hui, Paris 8e, 12 h 00"],
      ["/favoris#favorite-changes-title", "2 changementschangements récents sur vos favoris"],
      ["/alertes", "5 nouvelles ventesnouvelles ventes dans vos 2 alertes"],
    ]);
  });

  it("dit « clôture » le jour où des ventes se clôturent, « favoris » quand une autre a lieu", () => {
    const closing = (id: string, closes_at = "2026-11-06T11:00:00Z") =>
      favorite(id, {
        sale_venue_type: "notary",
        sale_date: "2026-11-01T09:00:00Z",
        sale_procedure: {
          sale_window: { opens_at: "2026-11-01T09:00:00Z", closes_at },
        },
      });
    const today = (...todaySales: FavoriteSale[]) => {
      const { unmount } = render(<FollowedSalesSummary followed={followed({ todaySales })} />);
      const [[, text]] = caseTexts();
      unmount();
      return text;
    };
    expect(today(closing("a"))).toBe(
      "1 clôture aujourd’hui, 12 h 00clôture aujourd’hui, Lyon, 12 h 00",
    );
    // Clôture à minuit pile à Paris : aucune heure.
    expect(today(closing("a", "2026-11-06T23:00:00Z"))).toBe(
      "1 clôture aujourd’huiclôture aujourd’hui, Lyon",
    );
    expect(today(closing("a"), closing("b"))).toBe("2 clôtures aujourd’huiclôtures aujourd’hui");
    expect(today(closing("a"), favorite("b"))).toBe("2 aujourd’huifavoris aujourd’hui");
  });

  it("n'affiche pas la case du jour sans favori aujourd'hui, et dit « 12+ » au plafond de lecture", () => {
    render(
      <FollowedSalesSummary
        followed={followed({
          favorites: [favorite("a")],
          alertNews: { saleCount: 12, alertCount: 1, capped: true },
        })}
      />,
    );
    expect(caseTexts()).toEqual([
      ["/favoris", "1 favorifavori"],
      ["/alertes", "12+ nouvelles ventesnouvelles ventes dans votre alerte"],
    ]);
  });

  it("garde des cibles de 44 px et une rangée qui défile sur mobile", () => {
    render(<FollowedSalesSummary followed={followed({ favorites: [favorite("a")] })} />);
    const nav = screen.getByRole("navigation", { name: "Votre suivi" });
    expect(nav.className).toContain("overflow-x-auto");
    // Une ligne de texte de 20 px et 12 px de marge de chaque côté.
    expect(within(nav).getByRole("link").className).toContain("py-3 text-sm");
  });
});
