import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ select: vi.fn(), read: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({
      select: (columns: string) => {
        mocks.select(columns);
        return { eq: () => ({ maybeSingle: mocks.read }) };
      },
    }),
  },
}));

import { saleMentionsPartialRights } from "./partial-rights.server";

beforeEach(() => vi.clearAllMocks());

it("lit la mention d'une vente, sans l'extrait de l'annonce", async () => {
  mocks.read.mockResolvedValueOnce({ data: { property_rights_kinds: ["usufruct"] }, error: null });
  expect(await saleMentionsPartialRights("sale-1")).toBe(true);
  expect(mocks.select.mock.calls[0]![0]).not.toContain("evidence");

  mocks.read.mockResolvedValueOnce({ data: { property_rights_kinds: null }, error: null });
  expect(await saleMentionsPartialRights("sale-1")).toBe(false);
});

it("dit « on ne sait pas » d'une lecture en échec ou d'une vente introuvable", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.read.mockResolvedValueOnce({ data: null, error: { code: "57014" } });
  expect(await saleMentionsPartialRights("sale-1")).toBeNull();
  mocks.read.mockResolvedValueOnce({ data: null, error: null });
  expect(await saleMentionsPartialRights("sale-1")).toBeNull();
});
