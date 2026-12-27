// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuctionSale } from "@/lib/types";
import { SalePublicDeadline, saleDeadline } from "./SalePublicDeadline";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const sale = (overrides: Partial<AuctionSale>) =>
  ({ id: "sale-1", sale_venue_type: "notary", ...overrides }) as AuctionSale;

// 6 novembre 2026, 9 h à Paris.
const NOW = new Date("2026-11-06T08:00:00Z");

describe("saleDeadline", () => {
  it("dit « Aujourd'hui à 12 h 00 » le jour même, en ton urgent", () => {
    expect(saleDeadline(sale({ sale_date: "2026-11-06T11:00:00Z" }), NOW)).toEqual({
      label: "Aujourd’hui à 12 h 00",
      tone: "danger",
    });
  });

  it("dit que l'heure reste à confirmer quand seule la date est connue", () => {
    expect(saleDeadline(sale({ sale_date: "2026-11-06" }), NOW)).toEqual({
      label: "Aujourd’hui · heure à confirmer",
      tone: "danger",
    });
  });

  it("dit « Demain » puis « Dans N jours », en ton d'attention jusqu'à sept jours", () => {
    expect(saleDeadline(sale({ sale_date: "2026-11-07T09:30:00Z" }), NOW)).toEqual({
      label: "Demain à 10 h 30",
      tone: "warning",
    });
    expect(saleDeadline(sale({ sale_date: "2026-11-13" }), NOW)).toEqual({
      label: "Dans 7 jours",
      tone: "warning",
    });
    expect(saleDeadline(sale({ sale_date: "2026-11-20T09:00:00Z" }), NOW)).toEqual({
      label: "Dans 14 jours",
      tone: "neutral",
    });
  });

  describe("séance d'un seul jour, avec son heure de fin", () => {
    const session = (day: string) => ({
      sale_date: `${day}T13:00:00Z`,
      sale_procedure: {
        sale_window: null,
        sale_session: { opens_at: `${day}T13:00:00Z`, closes_at: `${day}T16:00:00Z` },
      },
    });

    it.each(["tribunal", "notary"] as const)(
      "%s : le jour de la vente, pas une clôture",
      (venue) => {
        const label = (day: string) =>
          saleDeadline(sale({ sale_venue_type: venue, ...session(day) }), NOW)?.label;
        expect(label("2026-11-06")).toBe("Aujourd’hui à 14 h 00");
        expect(label("2026-11-07")).toBe("Demain à 14 h 00");
        expect(label("2026-11-18")).toBe("Dans 12 jours");
      },
    );

    it("se tait une fois la séance du notaire finie, comme l'avis de la fiche", () => {
      const ended = new Date("2026-11-06T16:30:00Z");
      expect(saleDeadline(sale(session("2026-11-06")), ended)).toBeNull();
    });
  });

  it("garde la clôture d'une vente ouverte aux offres plusieurs jours", () => {
    const offers = sale({
      sale_date: "2026-11-02T09:00:00Z",
      sale_procedure: {
        sale_window: { opens_at: "2026-11-02T09:00:00Z", closes_at: "2026-11-07T11:00:00Z" },
      },
    });
    expect(saleDeadline(offers, NOW)?.label).toBe("Clôture demain");
    expect(saleDeadline(offers, new Date("2026-11-07T11:00:00Z"))).toBeNull();
  });

  it.each([
    ["reportée", { status: "postponed", postponed_new_date: "2099-01-05T09:00:00Z" }],
    ["adjugée le jour même", { adjudication_price_eur: 120_000 }],
  ])("se tait dès la clôture d'une vente %s", (_, overrides) => {
    const offers = sale({
      sale_date: "2099-01-05T09:00:00Z",
      sale_procedure: {
        sale_window: { opens_at: "2099-01-05T09:00:00Z", closes_at: "2099-01-08T11:00:00Z" },
      },
      ...overrides,
    });
    expect(saleDeadline(offers, new Date("2099-01-08T10:00:00Z"))?.label).toBe(
      "Clôture aujourd’hui",
    );
    expect(saleDeadline(offers, new Date("2099-01-08T14:00:00Z"))).toBeNull();
  });

  it("se tait après la séance d'un jour dont le résultat est renseigné", () => {
    const sold = sale({
      sale_date: "2026-11-06T09:00:00Z",
      adjudication_price_eur: 120_000,
      sale_procedure: {
        sale_session: { opens_at: "2026-11-06T09:00:00Z", closes_at: "2026-11-06T11:00:00Z" },
      },
    });
    expect(saleDeadline(sold, new Date("2026-11-06T13:00:00Z"))).toBeNull();
  });

  it("ne dit rien d'une vente passée ni d'une vente sans date", () => {
    expect(saleDeadline(sale({ sale_date: "2026-11-05T09:00:00Z" }), NOW)).toBeNull();
    expect(saleDeadline(sale({ sale_date: null }), NOW)).toBeNull();
  });
});

describe("SalePublicDeadline", () => {
  it("n'écrit rien dans le HTML du serveur, puis la pastille apparaît après l'hydratation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const element = <SalePublicDeadline sale={sale({ sale_date: "2026-11-06T11:00:00Z" })} />;
    const html = renderToString(element);
    expect(html).toBe("");
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    const recoverable: unknown[] = [];
    await act(async () => {
      hydrateRoot(container, element, { onRecoverableError: (error) => recoverable.push(error) });
    });
    expect(container.textContent).toBe("Aujourd’hui à 12 h 00");
    expect(recoverable).toEqual([]);
    container.remove();
  });

  it("rend la pastille dans le navigateur", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    render(<SalePublicDeadline sale={sale({ sale_date: "2026-11-16" })} />);
    expect(screen.getByTestId("public-sale-deadline").textContent).toBe("Dans 10 jours");
  });
});
