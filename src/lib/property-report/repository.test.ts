import { afterEach, describe, expect, it, vi } from "vitest";
import { NotFoundError } from "@/lib/api-errors";
import type { SupabaseClient } from "@/lib/property-reports";
import { createFakeSupabase } from "@/test/fake-supabase";

const mocks = vi.hoisted(() => ({
  assertSalePublicationVisible: vi.fn(),
}));

vi.mock("@/lib/sale-publication-guard", () => ({
  assertSalePublicationVisible: mocks.assertSalePublicationVisible,
  getPublicationVisibleSaleIds: vi.fn(),
}));

import { getReport } from "./repository";

afterEach(() => vi.resetAllMocks());

function reportsTable() {
  const db = createFakeSupabase({
    saved_property_reports: [
      {
        id: "report-51",
        user_id: "owner-1",
        sale_id: "sale-51",
        title: "TITRE-LIBRE-5151",
        user_notes: "NOTES-PRIVEES-5152",
      },
    ],
  });
  return db.client as unknown as SupabaseClient;
}

describe("property report repository", () => {
  it("loads the 51st report directly by its identifier, for its owner only, publication-checked", async () => {
    const supabase = reportsTable();

    await expect(getReport(supabase, "owner-1", "report-51")).resolves.toMatchObject({
      id: "report-51",
      sale_id: "sale-51",
    });
    expect(mocks.assertSalePublicationVisible).toHaveBeenCalledWith("sale-51");
    await expect(getReport(supabase, "owner-2", "report-51")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("reads neither the old free title nor the notes: the detail, the PDF and the share never get them", async () => {
    const report = await getReport(reportsTable(), "owner-1", "report-51");

    expect(report).not.toHaveProperty("title");
    expect(report).not.toHaveProperty("user_notes");
  });
});
