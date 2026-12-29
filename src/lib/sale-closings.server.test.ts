import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ filter: vi.fn(), limit: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => {
  const query = {
    select: () => query,
    in: (...args: unknown[]) => {
      mocks.filter("in", ...args);
      return query;
    },
    neq: (...args: unknown[]) => {
      mocks.filter("neq", ...args);
      return query;
    },
    or: (...args: unknown[]) => {
      mocks.filter("or", ...args);
      return query;
    },
    order: () => query,
    limit: mocks.limit,
  };
  return { supabaseAdmin: { from: () => query } };
});

import { readSaleClosings } from "./sale-closings.server";

const NOW = new Date("2027-01-10T08:00:00Z");
const WINDOW = { opens_at: "2027-01-08T08:00:00+00:00", closes_at: "2027-01-14T13:00:00+00:00" };

function row(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    sale_date: WINDOW.opens_at,
    sale_venue_type: "notary",
    sale_window: WINDOW,
    sale_session: null,
    sale_timezone: null,
    ...overrides,
  };
}

beforeEach(() => {
  mocks.filter.mockReset();
  mocks.limit.mockReset();
});
afterEach(() => vi.restoreAllMocks());

it("rend en une lecture la clôture des seules ventes ouvertes plusieurs jours", async () => {
  mocks.limit.mockResolvedValue({
    data: [
      row("fenetre"),
      row("seance", { sale_window: null, sale_session: WINDOW }),
      row("un-jour", { sale_window: { ...WINDOW, closes_at: "2027-01-08T13:00:00+00:00" } }),
      row("tribunal", { sale_venue_type: "tribunal" }),
      row("illisible", { sale_window: { ...WINDOW, closes_at: "14 janvier" } }),
      row("autre-date", { sale_date: "2027-02-20T08:00:00+00:00" }),
    ],
    error: null,
  });
  expect([...(await readSaleClosings(NOW))]).toEqual([
    ["fenetre", WINDOW.closes_at],
    ["seance", WINDOW.closes_at],
  ]);
  expect(mocks.limit).toHaveBeenCalledTimes(1);
});

it("écarte les ventes passées et au tribunal sans lire leur JSON, et les clôtures anciennes", async () => {
  mocks.limit.mockResolvedValue({ data: [], error: null });
  await readSaleClosings(NOW);
  expect(mocks.filter.mock.calls).toEqual([
    ["in", "status", ["upcoming", "unknown"]],
    ["neq", "sale_venue_type", "tribunal"],
    [
      "or",
      "sale_procedure->sale_window->>closes_at.gte.2027-01-08,sale_procedure->sale_session->>closes_at.gte.2027-01-08",
    ],
  ]);
});

it("n'arrête pas la page quand la lecture échoue", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.limit.mockResolvedValue({ data: null, error: { message: "timeout" } });
  expect((await readSaleClosings(NOW)).size).toBe(0);
});
