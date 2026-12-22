import { describe, expect, it } from "vitest";
import {
  isActiveComparableSale,
  isPastDueDate,
  saleClosesAt,
  saleDueDate,
  saleWindow,
} from "./sale-window";
import { listingSaleStatus } from "./listing-evidence";
import type { AuctionSale } from "./types";
import { EXAMPLE_SALE } from "./example-sale";

const window = { opens_at: "2026-09-16T13:00:00Z", closes_at: "2026-09-17T13:00:00Z" };
const sale = (value: unknown = window, status = "upcoming"): AuctionSale => ({
  ...EXAMPLE_SALE,
  sale_date: window.opens_at,
  sale_procedure: { sale_window: value },
  status,
});

describe("source bidding window", () => {
  it("does not describe an audience slot as ongoing online bidding", () => {
    const session: AuctionSale = {
      ...EXAMPLE_SALE,
      sale_date: window.opens_at,
      sale_procedure: { sale_session: window },
    };
    expect(listingSaleStatus(session, new Date("2026-09-17T08:00:00Z"))).toBeNull();
    expect(listingSaleStatus(session, new Date(window.closes_at))).toContain(
      "résultat à confirmer",
    );
  });
  it("stays ongoing after midnight and ends at the published closing instant", () => {
    expect(listingSaleStatus(sale(), new Date("2026-09-17T08:00:00Z"))).toBe("Enchères en cours");
    expect(listingSaleStatus(sale(), new Date(window.closes_at))).toBe(
      "Date de vente passée · résultat à confirmer",
    );
    expect(listingSaleStatus(sale(), new Date("2026-09-16T12:59:00Z"))).toBeNull();
  });
  it("preserves cancellation and postponement over the calendar", () => {
    expect(listingSaleStatus(sale(window, "cancelled"), new Date(window.opens_at))).toBe(
      "Vente annulée",
    );
    expect(listingSaleStatus(sale(window, "postponed"), new Date(window.opens_at))).toContain(
      "Vente reportée",
    );
  });
  it("rejects missing zones, missing boundaries and reversed intervals", () => {
    for (const value of [
      null,
      {},
      { ...window, opens_at: "2026-09-16T13:00:00" },
      { ...window, closes_at: window.opens_at },
      { ...window, closes_at: "2026-09-15T13:00:00Z" },
    ]) {
      expect(saleWindow(sale(value))).toBeNull();
    }
  });
});

describe("échéance : la clôture d'une vente ouverte plusieurs jours, sinon la date de vente", () => {
  const SALE_DATE = "2026-12-21T13:00:00Z";
  const range = (opens_at: string, closes_at: string) => ({ opens_at, closes_at });
  const several = range(SALE_DATE, "2026-12-27T17:00:00Z");
  const due = (sale_procedure: AuctionSale["sale_procedure"]) =>
    saleDueDate({ sale_date: SALE_DATE, sale_procedure });

  it("suit la clôture de la fenêtre, ou de la séance à défaut de fenêtre lisible", () => {
    const closing = { date: several.closes_at, closing: true };
    expect(due({ sale_window: several })).toEqual(closing);
    expect(due({ sale_session: several })).toEqual(closing);
    expect(due({ sale_window: { opens_at: "bientôt" }, sale_session: several })).toEqual(closing);
  });

  it.each([
    ["sans procédure", null],
    ["un seul jour", { sale_window: range(SALE_DATE, "2026-12-21T17:00:00Z") }],
    ["clôture sans fuseau", { sale_window: range(SALE_DATE, "2026-12-27T17:00:00") }],
    ["clôture illisible", { sale_window: range(SALE_DATE, "2026-13-45T17:00:00Z") }],
    ["clôture avant l'ouverture", { sale_window: range(SALE_DATE, "2026-12-20T17:00:00Z") }],
  ])("garde la date de vente : %s", (_, procedure) => {
    expect(due(procedure)).toEqual({ date: SALE_DATE, closing: false });
  });

  it.each([
    // Deux jours en UTC, un seul à Paris ; puis l'inverse, en hiver et en été.
    ["2026-12-20T23:30:00Z", "2026-12-21T17:00:00Z", false],
    ["2026-12-21T22:30:00Z", "2026-12-21T23:30:00Z", true],
    ["2026-07-10T21:30:00Z", "2026-07-10T22:30:00Z", true],
    // Le jour du passage à l'heure d'hiver dure 25 heures, celui de l'heure d'été 23.
    ["2026-10-24T22:00:00Z", "2026-10-25T22:59:00Z", false],
    ["2026-03-28T23:00:00Z", "2026-03-29T22:01:00Z", true],
  ])("compte les jours de Paris : %s → %s", (opens, closes, isClosing) => {
    expect(
      saleClosesAt({ sale_date: null, sale_procedure: { sale_window: range(opens, closes) } }),
    ).toBe(isClosing ? closes : null);
  });

  it("ne donne jamais de clôture à une audience au tribunal qui passe minuit", () => {
    const sale_session = range(SALE_DATE, "2026-12-21T23:30:00Z");
    const sale = { sale_date: SALE_DATE, sale_procedure: { sale_session } };
    expect(saleClosesAt({ ...sale, sale_venue_type: "tribunal" })).toBeNull();
    expect(saleClosesAt({ ...sale, sale_venue_type: "notary" })).toBe(sale_session.closes_at);
  });

  it("rattache une fin à 0 h 00 pile au jour qui s'achève", () => {
    // Minuit à Paris le 22 : la séance du 21 reste sur un jour. Le 28 : la clôture est le 27.
    expect(due({ sale_window: range(SALE_DATE, "2026-12-21T23:00:00Z") }).closing).toBe(false);
    const closing = due({ sale_window: range(SALE_DATE, "2026-12-28T00:00:00+01:00") });
    expect(isPastDueDate(closing, new Date("2026-12-27T22:59:00Z"))).toBe(false);
    expect(isPastDueDate(closing, new Date("2026-12-27T23:00:00Z"))).toBe(true);
    expect(closing).toEqual({ date: "2026-12-27", closing: true });
  });

  it("garde la clôture d'une vente dont l'ouverture ou la date tombe à 0 h 00 pile", () => {
    // Minuit à Paris le 22 : la date de vente est l'ouverture, pas la veille.
    const opens = "2026-12-21T23:00:00Z";
    const dated = (sale_date: string, closes: string) =>
      saleClosesAt({ sale_date, sale_procedure: { sale_window: range(opens, closes) } });
    expect(dated(opens, several.closes_at)).toBe(several.closes_at);
    expect(dated(opens, "2026-12-27T23:00:00Z")).toBe("2026-12-27");
    expect(dated("2026-12-26T23:00:00Z", several.closes_at)).toBe(several.closes_at);
  });

  it("garde la date de séance que la source donne hors de l'ouverture et de la clôture", () => {
    const dated = (sale_date: string | null, sale_window = several) =>
      saleDueDate({ sale_date, sale_procedure: { sale_window } });
    const session = "2026-12-24T13:00:00Z";
    expect(dated(session)).toEqual({ date: session, closing: false });
    for (const sale_date of [several.opens_at, several.closes_at, null]) {
      expect(dated(sale_date)).toEqual({ date: several.closes_at, closing: true });
    }
    // Une date de vente égale à une clôture de minuit reste la clôture.
    const midnight = "2026-12-27T23:00:00Z";
    expect(dated(midnight, range(SALE_DATE, midnight)).closing).toBe(true);
  });

  it("passe une clôture à son heure, un jour de vente au minuit de Paris qui le suit", () => {
    const closing = due({ sale_window: several });
    expect(isPastDueDate(closing, new Date("2026-12-27T16:59:00Z"))).toBe(false);
    expect(isPastDueDate(closing, new Date(several.closes_at))).toBe(true);
    const day = due(null);
    expect(isPastDueDate(day, new Date("2026-12-21T22:59:00Z"))).toBe(false);
    expect(isPastDueDate(day, new Date("2026-12-21T23:00:00Z"))).toBe(true);
    expect(isPastDueDate({ date: null, closing: false })).toBe(false);
  });
});

describe("active comparable eligibility", () => {
  it("keeps a bidding window active after opening and excludes it at closing", () => {
    expect(isActiveComparableSale(sale(), new Date("2026-09-17T08:00:00Z"))).toBe(true);
    expect(isActiveComparableSale(sale(), new Date(window.closes_at))).toBe(false);
  });
  it("excludes cancelled, postponed, withdrawn and completed sales despite future dates", () => {
    for (const status of [
      "cancelled",
      "canceled",
      "postponed",
      "withdrawn",
      "past",
      "adjudicated",
      "sold",
    ]) {
      expect(isActiveComparableSale(sale(window, status), new Date("2026-09-15T08:00:00Z"))).toBe(
        false,
      );
    }
  });
  it("keeps a date-only sale through its Paris calendar day, with no invented hour", () => {
    const candidate = {
      ...EXAMPLE_SALE,
      status: "upcoming",
      sale_procedure: null,
      sale_date: "2026-09-17",
    };
    expect(isActiveComparableSale(candidate, new Date("2026-09-17T21:59:00Z"))).toBe(true);
    expect(isActiveComparableSale(candidate, new Date("2026-09-17T22:00:00Z"))).toBe(false);
    expect(isActiveComparableSale({ ...candidate, sale_date: null })).toBe(false);
  });
});
