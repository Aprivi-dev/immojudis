// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SaleCountdown } from "./SaleCountdown";
import { saleDeadline } from "./SalePublicDeadline";
import { buildPlanning, plannedSales, planningDaysLabel } from "@/lib/favorite-planning";
import type { FavoriteSale } from "@/lib/favorites";
import {
  nextLocalMidnight,
  resolveSaleCountdownTarget,
  saleDeadlineCalendarDays,
} from "@/lib/sale-countdown";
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

describe("sale countdown, vente reportée", () => {
  it("ne compte pas les jours jusqu'à une date qui n'est plus celle de la vente", () => {
    vi.useFakeTimers({ now: new Date("2026-12-27T09:00:00Z") });
    const postponed = sale({
      status: "postponed",
      sale_date: "2027-01-02T09:00:00Z",
      postponed_new_date: null,
    });
    const { container, rerender } = render(<SaleCountdown sale={postponed} />);
    expect(container.textContent?.trim()).toBe("Vente reportée");
    expect(saleDeadline(postponed, new Date())).toBeNull();

    const newDate = "2027-01-12T09:00:00Z";
    rerender(
      <SaleCountdown sale={{ ...postponed, sale_date: newDate, postponed_new_date: newDate }} />,
    );
    expect(container.textContent?.trim()).toBe("J-16");

    rerender(<SaleCountdown sale={{ ...postponed, status: "cancelled" }} />);
    expect(container.textContent?.trim()).toBe("Vente annulée");
  });
});

describe("sale countdown deadline", () => {
  it("uses Paris midnight across both daylight-saving transitions", () => {
    expect(nextLocalMidnight("2026-03-29").toISOString()).toBe("2026-03-29T22:00:00.000Z");
    expect(nextLocalMidnight("2026-10-25").toISOString()).toBe("2026-10-25T23:00:00.000Z");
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

describe("pastille « J-x » d'une vente à heure connue", () => {
  const chipAt = (now: string, saleDate: string) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    const { container, unmount } = render(<SaleCountdown sale={sale({ sale_date: saleDate })} />);
    const text = container.textContent?.trim();
    unmount();
    return text;
  };

  it("compte comme la fiche et le planning des favoris, même tard le soir", () => {
    // Le 21 à 23 h pour une audience du 24 à 10 h : 59 heures, trois jours civils.
    const now = "2026-12-21T22:00:00Z";
    const hearing = sale({ sale_date: "2026-12-24T09:00:00Z", status: "upcoming" });
    const { dated } = buildPlanning({
      sales: plannedSales({
        favorites: [{ saleId: hearing.id, sale: hearing } as FavoriteSale],
        unavailableSaleIds: [],
        unlocked: [],
      }),
      now: new Date(now),
    });
    expect(planningDaysLabel(dated[0]!.daysUntil)).toBe("J-3");
    expect(saleDeadline(hearing, new Date(now))?.label).toBe("Dans 3 jours");
    expect(chipAt(now, hearing.sale_date!)).toBe("J-3");
  });

  it.each([
    ["23 h, audience le surlendemain matin", "2026-12-21T22:00:00Z", "2026-12-23T09:00:00Z", "J-2"],
    ["24 h pile", "2026-12-21T09:00:00Z", "2026-12-22T09:00:00Z", "J-1"],
    ["passage à l'heure d'été (71 h)", "2026-03-27T09:00:00Z", "2026-03-30T08:00:00Z", "J-3"],
    ["passage à l'heure d'hiver (25 h)", "2026-10-24T08:00:00Z", "2026-10-25T09:00:00Z", "J-1"],
    ["veille au soir de l'heure d'hiver", "2026-10-24T21:30:00Z", "2026-10-26T08:00:00Z", "J-2"],
  ])("écrit les jours civils de Paris : %s", (_, now, saleDate, expected) => {
    expect(chipAt(now, saleDate)).toBe(expected);
  });

  it.each([
    ["23 h la veille", "2026-12-21T22:00:00Z", "2026-12-22T09:00:00Z", "11h 0m"],
    ["veille, à une minute des 24 h", "2026-12-21T09:01:00Z", "2026-12-22T09:00:00Z", "23h 59m"],
    ["veille de l'heure d'été (23 h)", "2026-03-28T09:00:00Z", "2026-03-29T08:00:00Z", "23h 0m"],
    ["jour même", "2026-12-21T08:00:00Z", "2026-12-21T13:30:00Z", "5h 30m"],
    ["dernière heure", "2026-12-21T13:00:00Z", "2026-12-21T13:30:00Z", "30 min"],
    // Ce jour-là dure 25 heures : jamais « J-0 ».
    ["jour même, heure d'hiver", "2026-10-24T22:00:00Z", "2026-10-25T22:30:00Z", "24h 30m"],
    ["vente passée", "2026-12-21T14:00:00Z", "2026-12-21T13:30:00Z", "Vente passée"],
  ])("garde les heures et minutes, sans « J-x » : %s", (_, now, saleDate, expected) => {
    expect(chipAt(now, saleDate)).toBe(expected);
  });

  it("laisse le format bloc en durée exacte", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-21T22:00:00Z"));
    const { container } = render(
      <SaleCountdown variant="block" sale={sale({ sale_date: "2026-12-24T09:00:00Z" })} />,
    );
    expect(container.textContent).toContain("2jours11h0min");
  });
});

describe("clôture à minuit UTC pile", () => {
  // Une vraie heure sur place : 20 h la veille en Martinique, 4 h à La Réunion, 1 h à Paris.
  const closing = (sale_timezone?: string) =>
    sale({
      sale_date: "2027-01-18T13:00:00Z",
      sale_venue_type: "notary",
      status: "upcoming",
      sale_procedure: {
        sale_timezone,
        sale_window: { opens_at: "2027-01-18T13:00:00Z", closes_at: "2027-01-21T00:00:00Z" },
      },
    });

  it.each([
    ["Martinique, le 20 à 11 h", "America/Martinique", "2027-01-20T15:00:00Z", 0, "9h 0m"],
    ["Martinique, le 19 à 11 h", "America/Martinique", "2027-01-19T15:00:00Z", 1, "J-1"],
    ["Cayenne, le 20 à 12 h", "America/Cayenne", "2027-01-20T15:00:00Z", 0, "9h 0m"],
    ["La Réunion, le 20 à 19 h", "Indian/Reunion", "2027-01-20T15:00:00Z", 1, "9h 0m"],
    ["La Réunion, le 21 à 1 h", "Indian/Reunion", "2027-01-20T21:00:00Z", 0, "3h 0m"],
    ["Paris, le 20 à 16 h", undefined, "2027-01-20T15:00:00Z", 1, null],
  ])("compte les jours du lieu : %s", (_, timeZone, now, days, text) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    const item = closing(timeZone);
    expect(saleDeadlineCalendarDays(resolveSaleCountdownTarget(item)!, new Date(now))).toBe(days);
    const { container } = render(<SaleCountdown sale={item} variant="chip" />);
    if (text) expect(container.textContent).toContain(text);
    const chip = container.querySelector("[class*='text-danger'], [class*='text-warning']");
    expect(chip?.className).toMatch(days === 0 ? /text-danger/ : /text-warning/);
  });

  it("dit « Clôture aujourd'hui » sur la fiche le jour même en Martinique", () => {
    const label = saleDeadline(
      closing("America/Martinique"),
      new Date("2027-01-20T15:00:00Z"),
    )?.label;
    expect(label).toMatch(/aujourd/);
  });
});
