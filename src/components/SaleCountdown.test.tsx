// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SaleCountdown } from "./SaleCountdown";
import { nextParisMidnight, resolveSaleCountdownTarget } from "@/lib/sale-countdown";
import type { AuctionSale } from "@/lib/types";

function sale(fields: Partial<AuctionSale>): AuctionSale {
  return { id: "countdown", ...fields } as AuctionSale;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("sale countdown, vente passée", () => {
  it("dit « Vente passée » par défaut, et se tait avec omitPast (pastille seule)", () => {
    const past = sale({ sale_date: "2020-03-12T09:00:00Z" });
    const { container, rerender } = render(<SaleCountdown sale={past} variant="chip" />);
    expect(screen.getAllByText("Vente passée")).toHaveLength(1);
    rerender(<SaleCountdown sale={past} variant="chip" omitPast />);
    expect(screen.queryByText("Vente passée")).toBeNull();
    expect(container.textContent).toBe("");
    // Le bloc de la fiche garde son message : omitPast ne concerne que la pastille.
    rerender(<SaleCountdown sale={past} variant="block" omitPast />);
    expect(screen.getByText("Vente passée")).toBeTruthy();
  });
});

describe("sale countdown deadline", () => {
  it("uses Paris midnight across both daylight-saving transitions", () => {
    expect(nextParisMidnight("2026-03-29").toISOString()).toBe("2026-03-29T22:00:00.000Z");
    expect(nextParisMidnight("2026-10-25").toISOString()).toBe("2026-10-25T23:00:00.000Z");
  });

  it("recognizes a historical date without an hour and uses its Paris civil day", () => {
    const target = resolveSaleCountdownTarget(
      sale({
        sale_date: "2026-10-24T23:30:00Z",
        raw_payload: { sale_date: "25 octobre 2026" },
      }),
    );
    expect(target?.kind).toBe("day");
    expect(target?.target?.toISOString()).toBe("2026-10-25T23:00:00.000Z");
  });

  it("uses a valid closing window after the opening instant has passed", () => {
    const target = resolveSaleCountdownTarget(
      sale({
        sale_date: "2026-10-03T08:00:00Z",
        raw_payload: {
          source_sale_schedule: {
            opens_at: "2026-10-03T08:00:00Z",
            closes_at: "2026-10-04T14:00:00Z",
          },
        },
      }),
    );
    expect(target?.kind).toBe("window");
    expect(target?.target?.toISOString()).toBe("2026-10-04T14:00:00.000Z");
  });

  it("keeps a precise instant and rejects an invalid civil date", () => {
    expect(resolveSaleCountdownTarget(sale({ sale_date: "2026-10-03T14:00:00Z" }))?.kind).toBe(
      "instant",
    );
    expect(resolveSaleCountdownTarget(sale({ sale_date: "2026-02-30" }))).toBeNull();
  });

  it("does not label a date-only hearing as passed during the day", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T12:00:00Z"));
    render(
      <SaleCountdown
        sale={sale({ sale_date: "2026-10-03T00:00:00Z", raw_payload: { date_precision: "day" } })}
      />,
    );
    expect(screen.getByText("Aujourd'hui · heure à confirmer")).toBeTruthy();
    expect(screen.queryByText("Vente passée")).toBeNull();
  });

  it("does not invent an expired deadline from an incomplete public preview", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T12:00:00Z"));
    render(<SaleCountdown sale={sale({ sale_date: "2026-10-02T00:00:00Z" })} precisionUnknown />);
    expect(screen.getByText("Échéance à confirmer")).toBeTruthy();
    expect(screen.queryByText("Vente passée")).toBeNull();
  });

  it("keeps the chip text at 12 px or more, never 10 px", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T12:00:00Z"));
    const { container, rerender } = render(
      <SaleCountdown sale={sale({ sale_date: "2026-10-02T00:00:00Z" })} precisionUnknown />,
    );
    expect(screen.getByText("Échéance à confirmer").className).toContain("text-xs");
    rerender(<SaleCountdown sale={sale({ sale_date: "2026-11-20T09:00:00Z" })} />);
    expect(container.innerHTML).not.toContain("text-[10px]");
    expect(container.querySelector("span.text-xs")).toBeTruthy();
  });

  it("suit la règle de la fiche : rouge le jour même, orange à 7 jours ou moins, neutre au-delà", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T08:00:00Z"));
    const chip = (saleDate: string, extra: Partial<AuctionSale> = {}) => {
      const { container, unmount } = render(
        <SaleCountdown sale={sale({ sale_date: saleDate, ...extra })} />,
      );
      const element = container.querySelector("span")!;
      const result = { text: element.textContent?.trim(), className: element.className };
      unmount();
      return result;
    };
    const today = chip("2026-10-03T14:00:00Z");
    expect(today.text).toBe("6h 0m");
    expect(today.className).toContain("text-danger");
    // Demain matin, à moins de 24 h : rouge sur les cartes avant, orange comme sur la fiche.
    const tomorrow = chip("2026-10-04T07:00:00Z");
    expect(tomorrow.className).toContain("text-warning");
    for (const saleDate of ["2026-10-06T09:00:00Z", "2026-10-10T09:00:00Z"]) {
      const soon = chip(saleDate);
      expect(soon.text).toMatch(/^J-\d$/);
      expect(soon.className, saleDate).toContain("text-warning");
    }
    const later = chip("2026-10-20T09:00:00Z");
    expect(later.text).toBe("J-17");
    expect(later.className).toContain("text-brand-navy");
    expect(later.className).not.toMatch(/text-(warning|danger|success)/);
    // Date seule : libellé court gardé, même ton.
    const dayOnly = chip("2026-10-08T00:00:00Z", { raw_payload: { date_precision: "day" } });
    expect(dayOnly.text).toBe("5 jours · heure à confirmer");
    expect(dayOnly.className).toContain("text-warning");
  });

  it("labels the countdown to the closing time of a bidding window", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T12:00:00Z"));
    render(
      <SaleCountdown
        variant="block"
        sale={sale({
          sale_date: "2026-10-03T08:00:00Z",
          raw_payload: {
            source_sale_schedule: {
              opens_at: "2026-10-03T08:00:00Z",
              closes_at: "2026-10-03T14:00:00Z",
            },
          },
        })}
      />,
    );
    expect(screen.getByText("Temps avant la clôture")).toBeTruthy();
    expect(screen.queryByText("Vente passée")).toBeNull();
  });
});
