import { beforeEach, describe, expect, it, vi } from "vitest";

/** Journal des passages simulé en mémoire, avec les filtres de la lecture réelle. */
const db = vi.hoisted(() => ({
  events: [] as Array<{ at: string; details: Record<string, unknown> }>,
  settings: {} as Record<string, unknown>,
  rpc: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => {
  class Query {
    private rows = db.events;
    private keep(test: (row: (typeof db.events)[number]) => boolean) {
      this.rows = this.rows.filter(test);
      return this;
    }
    select() {
      return this;
    }
    eq() {
      return this;
    }
    in(_column: string, codes: unknown[]) {
      return this.keep((row) => codes.includes(row.details.code));
    }
    not() {
      return this.keep((row) => row.details.manual !== true);
    }
    or(expression: string) {
      const codes = /not\.in\.\((.+)\)$/.exec(expression)![1].split(",");
      return this.keep((row) => !codes.includes(String(row.details.code)));
    }
    gt(_column: string, at: string) {
      return this.keep((row) => row.at > at);
    }
    order(_column: string, { ascending }: { ascending: boolean }) {
      this.rows = [...this.rows].sort((a, b) => a.at.localeCompare(b.at) * (ascending ? 1 : -1));
      return this;
    }
    async limit(count: number) {
      return { data: this.rows.slice(0, count), error: null };
    }
  }
  return { supabaseAdmin: { from: () => new Query(), rpc: db.rpc } };
});
vi.mock("@/lib/information-agent/autopilot-settings", () => ({
  loadAutopilotSettings: async () => db.settings,
}));

import { evaluateAutopilotBlockage } from "./autopilot-blockage";

const NOW = new Date("2026-12-15T10:00:00.000Z");
const run = (hoursAgo: number, code: string | null, details = {}) => ({
  at: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
  details: { code, ...details },
});
const refused = (hoursAgo: number) => run(hoursAgo, "not_ready", { failed: ["roundtrip"] });
const alert = () => {
  const [name, args] = db.rpc.mock.calls.at(-1)!;
  expect(name).toBe("sync_information_agent_autopilot_blocked_alert");
  return args as { p_active: boolean; p_details: Record<string, unknown> };
};

beforeEach(() => {
  db.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  db.settings = { mode: "live", autoStoppedAt: null, pausedUntil: null };
  db.events = [];
});

describe("alerte de blocage du mode réel", () => {
  it("refusé depuis plus de 24 heures : ouverte, avec la date et le contrôle en clair", async () => {
    db.events = [run(30, null), refused(28), refused(1)];
    expect(await evaluateAutopilotBlockage(NOW)).toEqual({ blocked: true });
    expect(alert()).toEqual({
      p_active: true,
      p_details: {
        since: refused(28).at,
        failed_checks: ["Aller-retour de réception prouvé depuis moins de 30 jours"],
        runbook: "docs/runbooks/information-agent.md, « Mode réel bloqué »",
      },
    });
  });

  it("aucun passage réussi dans le journal : compte depuis le premier refus", async () => {
    db.events = [refused(48), refused(1)];
    expect(await evaluateAutopilotBlockage(NOW)).toEqual({ blocked: true });
  });

  it("refus isolé avant un week-end : pas de blocage tant qu'aucun passage n'a eu lieu depuis", async () => {
    db.events = [run(66, null), refused(65), refused(64)];
    expect(await evaluateAutopilotBlockage(NOW)).toEqual({ blocked: false });
    db.events.push(refused(0));
    expect(await evaluateAutopilotBlockage(NOW)).toEqual({ blocked: true });
  });

  it("preuve d'aller-retour illisible à chaque passage : c'est aussi un blocage, avec sa cause", async () => {
    db.events = [run(30, null), run(28, "roundtrip_proof_error"), run(1, "roundtrip_proof_error")];
    expect(await evaluateAutopilotBlockage(NOW)).toEqual({ blocked: true });
    expect(alert().p_details.failed_checks).toEqual([
      "Preuve d’aller-retour illisible (base de données)",
    ]);
  });

  it("refusé depuis moins de 24 heures, ou repris depuis : refermée", async () => {
    db.events = [run(24, null), refused(23)];
    expect(await evaluateAutopilotBlockage(NOW)).toEqual({ blocked: false });
    db.events = [refused(48), run(1, null)];
    expect(await evaluateAutopilotBlockage(NOW)).toEqual({ blocked: false });
    expect(alert().p_active).toBe(false);
  });

  it("une preuve illisible ou un passage lancé à la main ne remet pas le compte à zéro", async () => {
    db.events = [
      refused(48),
      run(3, "roundtrip_proof_error"),
      run(2, null, { manual: true }),
      refused(1),
    ];
    expect(await evaluateAutopilotBlockage(NOW)).toEqual({ blocked: true });
  });

  it.each([
    ["simulation", { mode: "simulation" }],
    ["éteint", { mode: "off" }],
    ["arrêté automatiquement", { autoStoppedAt: "2026-12-14T10:00:00Z" }],
    ["en pause", { pausedUntil: "2026-12-16T10:00:00Z" }],
  ])("pilote %s : refermée, une autre règle l'a voulu", async (_label, overrides) => {
    Object.assign(db.settings, overrides);
    db.events = [refused(48), refused(1)];
    expect(await evaluateAutopilotBlockage(NOW)).toEqual({ blocked: false });
    expect(alert().p_active).toBe(false);
  });

  it("une écriture impossible est propagée", async () => {
    db.rpc.mockResolvedValue({ data: null, error: new Error("fonction absente") });
    await expect(evaluateAutopilotBlockage(NOW)).rejects.toThrow("fonction absente");
  });
});
