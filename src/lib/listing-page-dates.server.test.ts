import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HEARINGS_RPC_DAYS } from "@/lib/upcoming-hearings";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("next/cache", () => ({ unstable_cache: <T>(load: T) => load }));
vi.mock("@/lib/supabase-public.server", () => ({
  createPublicSupabaseClient: () => ({ rpc: mocks.rpc }),
}));

import { listingPageDates, loadListingPageDates } from "./listing-page-dates.server";

describe("dates des pages de liste", () => {
  beforeEach(() => mocks.rpc.mockReset());

  it("réunit un département écrit par son code et par son nom, à la date la plus récente", () => {
    const dates = listingPageDates([
      { kind: "department", key: "33", changed_at: "2026-12-20T09:00:00+00:00" },
      { kind: "department", key: "Gironde", changed_at: "2026-12-22T09:00:00.5+00:00" },
      { kind: "department", key: "ailleurs", changed_at: "2026-12-29T09:00:00+00:00" },
    ]);
    expect(dates.of({ kind: "department", key: "33" })).toBe("2026-12-22T09:00:00.5+00:00");
    // Un département inconnu n'a pas de page : il ne date pas l'index.
    expect(dates.newest("department")).toBe("2026-12-22T09:00:00.5+00:00");
    expect(dates.of({ kind: "department", key: "57" })).toBeUndefined();
    expect(dates.newest("tribunal")).toBeUndefined();
  });

  it("lit les dates par la fonction publique", async () => {
    mocks.rpc.mockResolvedValue({
      data: [{ kind: "hearings", key: "", changed_at: "2026-12-22T09:00:00Z" }],
      error: null,
    });
    const dates = await loadListingPageDates();
    expect(mocks.rpc).toHaveBeenCalledWith("list_listing_page_changes");
    expect(dates.of({ kind: "hearings" })).toBe("2026-12-22T09:00:00Z");
  });

  it("ne donne aucune date, sans lever, quand la lecture échoue", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    const dates = await loadListingPageDates();
    expect(dates.of({ kind: "catalogue" })).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("la base date les audiences sur la fenêtre que lit la page", () => {
    const migration = readFileSync(
      "supabase/migrations/20270105001200_visible_change_dates.sql",
      "utf8",
    );
    expect(migration).toContain(`between 0 and ${HEARINGS_RPC_DAYS}\n`);
  });
});
