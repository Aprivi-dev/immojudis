import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({ in: (_: string, ids: string[]) => ({ not: () => mocks.read(ids) }) }),
    }),
  },
}));

import { readPostponedNewDates } from "./postponed-sale.server";

afterEach(() => vi.restoreAllMocks());

it("rend les dates connues, et ne lit rien sans vente reportée", async () => {
  expect((await readPostponedNewDates([])).size).toBe(0);
  expect(mocks.read).not.toHaveBeenCalled();

  mocks.read.mockResolvedValue({
    data: [{ id: "a", postponed_new_date: "2027-03-12T08:30:00Z" }],
    error: null,
  });
  expect([...(await readPostponedNewDates(["a", "b"]))]).toEqual([["a", "2027-03-12T08:30:00Z"]]);
});

it("laisse la date à confirmer quand la lecture échoue", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.read.mockResolvedValue({ data: null, error: { message: "column does not exist" } });
  expect((await readPostponedNewDates(["a"])).size).toBe(0);
});
