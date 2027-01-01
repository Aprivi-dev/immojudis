import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  /** Dernier évènement de chaque nature (`sent`, `mode_changed`). */
  last: {} as Record<string, string | undefined>,
  run: null as { at: string; details: unknown } | null,
  error: null as Error | null,
  warning: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      let kind = "";
      const query = {
        select: () => query,
        eq: (column: string, value: string) => {
          if (column === "kind") kind = value;
          else expect([column, value]).toEqual(["after_values->>mode", "live"]);
          return query;
        },
        order: () => query,
        limit: async () => ({
          data: db.last[kind] ? [{ at: db.last[kind] }] : [],
          error: db.error,
        }),
      };
      return query;
    },
  },
}));
vi.mock("@/lib/information-agent/autopilot-settings", () => ({
  loadAutopilotSettings: async () => db.settings,
  loadLastWorkingAutopilotRun: async () => db.run,
  syncAutopilotWarning: db.warning,
}));

import { evaluateAutopilotNoSend } from "./autopilot-no-send";

/** Dernier envoi le lundi 7 décembre 2026 : mardi et mercredi sont les deux jours ouvrés complets. */
const MONDAY = "2026-12-07T10:00:00Z";
const at = (day: string) => new Date(`${day}T10:00:00Z`);
const active = async (day: string) => (await evaluateAutopilotNoSend(at(day))).active;

beforeEach(() => {
  db.warning.mockReset().mockResolvedValue(undefined);
  db.settings = { mode: "live", autoStoppedAt: null, pausedUntil: null };
  db.last = { mode_changed: "2026-12-01T09:00:00Z", sent: MONDAY };
  db.run = {
    at: "2026-12-09T15:00:00Z",
    details: { examined: 2, skip_not_class_a: 7, skip_sale_undated: 3 },
  };
  db.error = null;
});

describe("mode réel sans envoi", () => {
  it("s'ouvre après deux jours ouvrés complets, avec le motif dominant en clair", async () => {
    expect(await active("2026-12-09")).toBe(false);
    expect(await active("2026-12-10")).toBe(true);
    expect(db.warning).toHaveBeenLastCalledWith("no_send", true, {
      last_sent_at: MONDAY,
      main_reason: "aucun contact unique dans l’annonce",
      main_reason_count: 7,
      runbook: "docs/runbooks/information-agent.md, « Mode réel sans envoi »",
    });
  });

  it("week-end et jours fériés ne comptent pas", async () => {
    // Jeudi 24 décembre : vendredi 25 est férié, puis week-end ; lundi 28 et mardi 29 sont les deux jours.
    db.last.sent = "2026-12-24T10:00:00Z";
    db.run = { at: "2026-12-29T15:00:00Z", details: { examined: 0 } };
    expect(await active("2026-12-29")).toBe(false);
    expect(await active("2026-12-30")).toBe(true);
  });

  it("se referme au premier envoi", async () => {
    db.last.sent = "2026-12-10T09:45:00Z";
    expect(await active("2026-12-10")).toBe(false);
    expect(db.warning).toHaveBeenLastCalledWith("no_send", false, expect.anything());
  });

  it("compte depuis la mise en mode réel ou la fin d'une pause, si elle est plus récente", async () => {
    db.last = { mode_changed: "2026-12-08T09:00:00Z" };
    expect(await active("2026-12-10")).toBe(false);
    expect(await active("2026-12-11")).toBe(true);
    db.settings.pausedUntil = "2026-12-09T08:00:00Z";
    expect(await active("2026-12-11")).toBe(false);
  });

  it.each([
    ["simulation", { mode: "simulation" }],
    ["arrêt automatique", { autoStoppedAt: MONDAY }],
    ["pause en cours", { pausedUntil: "2026-12-20T00:00:00Z" }],
  ])("%s : refermée", async (_name, settings) => {
    Object.assign(db.settings, settings);
    expect(await active("2026-12-10")).toBe(false);
    expect(db.warning).toHaveBeenCalledExactlyOnceWith("no_send", false);
  });

  it("aucun passage n'a examiné la file depuis : laissé aux alertes « muet » et « bloqué »", async () => {
    db.run = { at: MONDAY, details: { examined: 1 } };
    expect(await active("2026-12-10")).toBe(false);
    db.run = null;
    expect(await active("2026-12-10")).toBe(false);
  });

  it("journal illisible : l'erreur remonte, l'alerte garde son état", async () => {
    db.error = new Error("illisible");
    await expect(active("2026-12-10")).rejects.toThrow("illisible");
    expect(db.warning).not.toHaveBeenCalled();
  });
});
