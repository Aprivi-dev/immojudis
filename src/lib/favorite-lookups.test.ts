import { describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabase } from "@/test/fake-supabase";

const mocks = vi.hoisted(() => ({ db: null as unknown as FakeSupabase }));
vi.mock("@/integrations/supabase/lazy", () => ({ getSupabase: async () => mocks.db.client }));

import { readFollowedSaleIds, readRecentFavorites } from "./favorite-lookups";

const row = (user_id: string, sale_id: string, created_at = "2026-11-01T10:00:00.000Z") => ({
  id: `${user_id}-${sale_id}`,
  user_id,
  sale_id,
  created_at,
  personal_status: null,
  bid_ceiling_eur: null,
});

describe("lectures légères des favoris", () => {
  it("ne rend que les ventes demandées que ce compte suit", async () => {
    mocks.db = createFakeSupabase({
      user_favorites: [row("alice", "a"), row("alice", "b"), row("bob", "c")],
    });

    expect(await readFollowedSaleIds("alice", ["a", "c", "d"])).toEqual(["a"]);
  });

  it("rend les favoris de ce compte, les plus récents d'abord, dans la limite demandée", async () => {
    mocks.db = createFakeSupabase({
      user_favorites: [
        row("alice", "ancienne", "2026-10-01T10:00:00.000Z"),
        row("alice", "récente"),
        row("alice", "moyenne", "2026-10-15T10:00:00.000Z"),
        row("bob", "autre", "2026-12-01T10:00:00.000Z"),
      ],
    });

    const favorites = await readRecentFavorites("alice", 2);

    expect(favorites.map(({ sale_id }) => sale_id)).toEqual(["récente", "moyenne"]);
  });
});
