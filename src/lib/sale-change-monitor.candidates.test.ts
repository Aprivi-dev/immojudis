import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  profilesOr: vi.fn(),
  tables: {} as Record<string, Array<Record<string, unknown>>>,
}));
vi.mock("@/lib/entitlements.server", () => ({ resolvePlanEntitlements: vi.fn() }));
vi.mock("@/lib/usage", () => ({ recordFeatureUsageEvent: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => {
  function table(name: string) {
    const query = {
      select: () => query,
      eq: () => query,
      order: () => query,
      range: async (from: number, to: number) => ({
        data: (mocks.tables[name] ?? []).slice(from, to + 1),
        error: null,
      }),
      or: (filter: string) => {
        if (name === "user_profiles") mocks.profilesOr(filter);
        return query;
      },
    };
    return query;
  }
  return { supabaseAdmin: { from: table } };
});

import { runSaleChangeMonitorBatch } from "@/lib/sale-change-monitor";

describe("candidats du suivi des changements", () => {
  beforeEach(() => {
    mocks.profilesOr.mockReset();
    mocks.tables = {};
  });

  it("seuls les comptes premium ou administrateurs sont retenus (plus les abonnés)", async () => {
    await runSaleChangeMonitorBatch();
    expect(mocks.profilesOr).toHaveBeenCalledWith("account_tier.eq.premium,user_role.eq.admin");
  });
});
