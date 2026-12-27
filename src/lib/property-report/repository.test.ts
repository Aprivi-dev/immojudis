import { afterEach, describe, expect, it, vi } from "vitest";
import { NotFoundError } from "@/lib/api-errors";
import type { SupabaseClient } from "@/lib/property-reports";
import { createFakeSupabase } from "@/test/fake-supabase";

const mocks = vi.hoisted(() => ({
  answerable: vi.fn(async (ids: string[]) => new Set(ids)),
}));

vi.mock("@/lib/withdrawn-sales.server", () => ({ readAnswerableSaleIds: mocks.answerable }));

import { getReport } from "./repository";

afterEach(() => vi.clearAllMocks());

/**
 * 51 rapports du même propriétaire : `report-51`, le plus ancien par `updated_at`, sort des 50
 * derniers que borne la liste.
 */
function reportsTable() {
  const newer = Array.from({ length: 50 }, (_, index) => ({
    id: `report-${index + 1}`,
    user_id: "owner-1",
    sale_id: `sale-${index + 1}`,
    updated_at: new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString(),
  }));
  const db = createFakeSupabase({
    saved_property_reports: [
      ...newer,
      {
        id: "report-51",
        user_id: "owner-1",
        sale_id: "sale-51",
        updated_at: "2026-10-01T10:00:00.000Z",
      },
    ],
  });
  return db.client as unknown as SupabaseClient;
}

describe("property report repository", () => {
  it("loads the 51st report, its owner's oldest, by its identifier, for its owner only, publication-checked", async () => {
    const supabase = reportsTable();

    await expect(getReport(supabase, "owner-1", "report-51")).resolves.toMatchObject({
      id: "report-51",
      sale_id: "sale-51",
    });
    expect(mocks.answerable).toHaveBeenCalledWith(["sale-51"]);
    mocks.answerable.mockResolvedValueOnce(new Set());
    await expect(getReport(supabase, "owner-1", "report-51")).rejects.toBeInstanceOf(NotFoundError);
    await expect(getReport(supabase, "owner-2", "report-51")).rejects.toBeInstanceOf(NotFoundError);
  });
});
