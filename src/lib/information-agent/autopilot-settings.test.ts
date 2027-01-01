import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  rows: [] as Array<Record<string, unknown>> | null,
  /** Lignes rendues lecture après lecture, avant `rows` (fonctions à plusieurs lectures). */
  rowsQueue: [] as Array<Array<Record<string, unknown>>>,
  error: null as Error | null,
  /** Ligne des réglages (`maybeSingle`). */
  settingsRow: null as Record<string, unknown> | null,
  calls: [] as Array<{ method: string; args: unknown[] }>,
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const query = {
    select: (...args: unknown[]) => (mocks.calls.push({ method: "select", args }), query),
    eq: (...args: unknown[]) => (mocks.calls.push({ method: "eq", args }), query),
    contains: (...args: unknown[]) => (mocks.calls.push({ method: "contains", args }), query),
    not: (...args: unknown[]) => (mocks.calls.push({ method: "not", args }), query),
    order: (...args: unknown[]) => (mocks.calls.push({ method: "order", args }), query),
    gte: (...args: unknown[]) => (mocks.calls.push({ method: "gte", args }), query),
    in: (...args: unknown[]) => (mocks.calls.push({ method: "in", args }), query),
    limit: (...args: unknown[]) => {
      mocks.calls.push({ method: "limit", args });
      const data = mocks.rowsQueue.length ? mocks.rowsQueue.shift() : mocks.rows;
      return Promise.resolve({ data, error: mocks.error });
    },
    maybeSingle: () => {
      mocks.calls.push({ method: "maybeSingle", args: [] });
      return Promise.resolve({ data: mocks.settingsRow, error: null });
    },
  };
  return {
    supabaseAdmin: {
      rpc: mocks.rpc,
      from: (table: string) => (mocks.calls.push({ method: "from", args: [table] }), query),
    },
  };
});

import {
  AUTOPILOT_RECIPIENT_TYPES,
  autopilotBudgetDecision,
  autopilotPhase,
} from "@/lib/information-agent/autopilot-rules";
import {
  evaluateAutopilotSilence,
  lastOnDemandAutopilotRunAt,
  loadAutopilotSettings,
  recordAutopilotAutoStop,
  loadAutopilotStats,
  loadLastAutopilotRunAt,
  loadLastWorkingAutopilotRun,
  sanitizeAutopilotEventDetails,
  scheduledWouldSendSince,
} from "@/lib/information-agent/autopilot-settings";

// Adresses fictives : sous-domaine inexistant de `notaires.fr`, `example.test`.
const NOW = new Date("2026-11-03T09:30:00Z"); // mardi 10 h 30 à Paris
const at = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const row = (overrides: Record<string, unknown>) => ({
  recipient_email: "etude@exemple-fictif.notaires.fr",
  recipient_kind: "source_contact",
  question_audience: "notary",
  approved_at: at(1),
  status: "sent",
  send_outcome: null,
  office_code: "33001",
  selected_email: "etude@exemple-fictif.notaires.fr",
  ...overrides,
});

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.rpc.mockResolvedValue({
    data: { sent_today_total: 2, today_by_domain: { "exemple-fictif.notaires.fr": 2 } },
    error: null,
  });
  mocks.rows = [];
  mocks.rowsQueue = [];
  mocks.error = null;
  mocks.settingsRow = null;
  mocks.calls.length = 0;
});

describe("interruption du pilote", () => {
  it("la base choisit entre pause et arrêt ; elle reçoit l'ouverture du prochain jour ouvré", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-06T15:00:00Z") });
    try {
      await recordAutopilotAutoStop("email_failed", {});
    } finally {
      vi.useRealTimers();
    }
    expect(mocks.rpc).toHaveBeenCalledWith("halt_information_agent_autopilot", {
      p_reason: "email_failed",
      p_details: {},
      p_resume_at: "2026-11-09T08:30:00.000Z",
    });
  });

  it("une pause simple garde sa durée en heures", async () => {
    await recordAutopilotAutoStop("delayed_24h", {}, 24);
    expect(mocks.rpc).toHaveBeenCalledWith("record_information_agent_autopilot_auto_stop", {
      p_reason: "delayed_24h",
      p_details: {},
      p_pause_hours: 24,
    });
  });
});

describe("types de destinataires ouverts", () => {
  it("avocat seul sans réglage lisible (ligne ou colonne absente) ; une valeur inconnue est ignorée", async () => {
    expect((await loadAutopilotSettings()).recipientTypes).toEqual(["lawyer"]);
    mocks.settingsRow = { mode: "live" };
    expect((await loadAutopilotSettings()).recipientTypes).toEqual(["lawyer"]);
    mocks.settingsRow = { mode: "live", autopilot_recipient_types: ["notary", "lawyer", "seller"] };
    expect((await loadAutopilotSettings()).recipientTypes).toEqual(["lawyer", "notary"]);
  });

  it("mêmes valeurs que la contrainte de la base", () => {
    const sql = readFileSync(
      join(
        process.cwd(),
        "supabase/migrations/20270105002500_information_agent_autopilot_recipient_types.sql",
      ),
      "utf8",
    );
    const quoted = AUTOPILOT_RECIPIENT_TYPES.map((type) => `'${type}'`);
    const list = quoted.join(", ");
    const withoutLawyer = quoted.filter((type) => type !== "'lawyer'").join(", ");
    expect(sql).toContain(`autopilot_recipient_types <@ array[${list}]`);
    expect(sql).toContain(`pg_catalog.unnest(array[${list}])`);
    expect(sql).toContain(`change.recipient_type not in (${withoutLawyer})`);
    expect(sql).toContain(`p_recipient_types <@ array[${withoutLawyer}]`);
  });
});

describe("compteurs du pilote : envois par structure sur un domaine partagé", () => {
  it("complète les compteurs SQL par une lecture seule des missions envoyées", async () => {
    mocks.rows = [
      row({}),
      // Même office, hier : compte pour la semaine, pas pour le jour.
      row({ approved_at: at(30) }),
      // Adresse changée par l'administrateur : le code d'office du brouillon ne vaut plus, la boîte compte.
      row({ recipient_email: "autre.boite@exemple-fictif.notaires.fr" }),
      // Échec ordinaire : rien n'est parti. Échec « à vérifier » : l'email est peut-être parti.
      row({ status: "failed", office_code: "75012" }),
      row({ status: "failed", send_outcome: "unverified", office_code: "75012" }),
      // Domaine propre : déjà compté par domaine dans la fonction SQL.
      row({ recipient_email: "contact@example.test", selected_email: "contact@example.test" }),
    ];
    const stats = await loadAutopilotStats(NOW);
    expect(stats.sentTodayTotal).toBe(2);
    expect(stats.todayByDomain).toEqual({ "exemple-fictif.notaires.fr": 2 });
    expect(stats.todayBySharedStructure).toEqual({
      "office|33001": 1,
      "mailbox|autre.boite@exemple-fictif.notaires.fr": 1,
      "office|75012": 1,
    });
    expect(stats.weekBySharedStructure).toEqual({
      "office|33001": 2,
      "mailbox|autre.boite@exemple-fictif.notaires.fr": 1,
      "office|75012": 1,
    });
    // Par type : tous les envois du jour, domaine propre compris.
    expect(stats.todayByRecipientType).toEqual({ notary: 4 });
    expect(stats.sharedStructureCountsComplete).toBe(true);
    // Lecture seule : une table, aucune écriture, et jamais tout `metadata`.
    expect(mocks.calls.map((call) => call.method)).toEqual([
      "from",
      "select",
      "gte",
      "in",
      "limit",
    ]);
    expect(mocks.calls[0].args).toEqual(["information_agent_missions"]);
    expect(String(mocks.calls[1].args[0])).not.toMatch(/(^|,)metadata(,|$)/);
  });

  it("greffe : compté par tribunal et sous son type, envois manuels compris", async () => {
    const court = {
      recipient_email: "greffe@justice.fr",
      question_audience: "other",
      address_origin: "court_registry_fallback",
      court_code: "agen",
    };
    mocks.rows = [row({ ...court, approved_at: at(6 * 24) }), row(court)];
    const stats = await loadAutopilotStats(NOW);
    expect(stats.weekBySharedStructure).toEqual({ "court|agen": 2 });
    expect(stats.todayByRecipientType).toEqual({ court_registry: 1 });
  });

  it("propage une lecture impossible : un plafond illisible ne vaut pas autorisation", async () => {
    mocks.error = new Error("base indisponible");
    await expect(loadAutopilotStats(NOW)).rejects.toThrow("base indisponible");
    mocks.error = null;
    mocks.rows = null;
    await expect(loadAutopilotStats(NOW)).rejects.toThrow("returned no data");
  });

  it("au-delà de 1 000 lignes : compte rendu incomplet, sans erreur, et le pilote n'écrit plus en domaine partagé", async () => {
    mocks.rows = Array.from({ length: 1000 }, () => row({}));
    const stats = await loadAutopilotStats(NOW);
    // Les compteurs SQL restent lisibles (l'écran d'administration s'affiche).
    expect(stats.sentTodayTotal).toBe(2);
    expect(stats).toMatchObject({
      todayBySharedStructure: {},
      weekBySharedStructure: {},
      todayByRecipientType: {},
      sharedStructureCountsComplete: false,
    });
    expect(
      autopilotBudgetDecision({
        stats: { ...stats, todayByDomain: {} },
        caps: { dayCap: 40, hourCap: 12, phase: autopilotPhase(null, [], NOW) },
        recipientType: "lawyer",
        domain: "exemple-fictif.notaires.fr",
        structure: { key: "office|75012", sharedDomain: "notaires.fr" },
        court: null,
        now: NOW,
        random: 0.5,
      }),
    ).toEqual({ ok: false, scope: "candidate", code: "structure_count_incomplete" });
  });
});

describe("passages lancés à la main : journal", () => {
  it("lit dans le journal le dernier passage `run` marqué « à la main » depuis la date donnée", async () => {
    const since = new Date("2026-11-14T12:50:00Z");
    mocks.rows = [];
    expect(await lastOnDemandAutopilotRunAt(since)).toBeNull();
    expect(mocks.calls).toEqual([
      { method: "from", args: ["information_agent_autopilot_events"] },
      { method: "select", args: ["at"] },
      { method: "eq", args: ["kind", "run"] },
      { method: "contains", args: ["details", { manual: true }] },
      { method: "gte", args: ["at", "2026-11-14T12:50:00.000Z"] },
      { method: "order", args: ["at", { ascending: false }] },
      { method: "limit", args: [1] },
    ]);
    mocks.rows = [{ at: "2026-11-14T12:56:00+00:00" }];
    expect(await lastOnDemandAutopilotRunAt(since)).toEqual(new Date("2026-11-14T12:56:00Z"));
  });

  it("envoi simulé d'un passage planifié depuis le début du jour : même définition que les jours effectifs", async () => {
    const since = new Date("2026-11-17T23:00:00Z");
    // Aucun envoi simulé : une seule lecture.
    expect(await scheduledWouldSendSince(since)).toBe(false);
    expect(mocks.calls).toEqual([
      { method: "from", args: ["information_agent_autopilot_events"] },
      { method: "select", args: ["run_id"] },
      { method: "eq", args: ["kind", "would_send"] },
      { method: "gte", args: ["at", "2026-11-17T23:00:00.000Z"] },
      { method: "limit", args: [1_000] },
    ]);

    // Envois simulés d'un seul passage, lancé à la main : ils ne comptent pas, la rotation reste permise.
    mocks.calls.length = 0;
    mocks.rowsQueue = [[{ run_id: "manuel" }, { run_id: "manuel" }], [{ run_id: "manuel" }]];
    expect(await scheduledWouldSendSince(since)).toBe(false);
    expect(mocks.calls.slice(5)).toEqual([
      { method: "from", args: ["information_agent_autopilot_events"] },
      { method: "select", args: ["run_id"] },
      { method: "eq", args: ["kind", "run"] },
      { method: "contains", args: ["details", { manual: true }] },
      { method: "in", args: ["run_id", ["manuel"]] },
      { method: "limit", args: [2] },
    ]);

    // Un passage planifié parmi eux : la journée compte déjà.
    mocks.rowsQueue = [[{ run_id: "manuel" }, { run_id: "planifie" }], [{ run_id: "manuel" }]];
    expect(await scheduledWouldSendSince(since)).toBe(true);
    // Sans run_id : compté comme planifié, comme dans la fonction SQL.
    mocks.rowsQueue = [[{ run_id: null }]];
    expect(await scheduledWouldSendSince(since)).toBe(true);
    // Lecture tronquée : vrai par prudence.
    mocks.rowsQueue = [Array.from({ length: 1_000 }, () => ({ run_id: "manuel" }))];
    expect(await scheduledWouldSendSince(since)).toBe(true);
  });

  it("une lecture impossible du journal est propagée (jamais un passage de plus)", async () => {
    mocks.error = new Error("base indisponible");
    await expect(lastOnDemandAutopilotRunAt(NOW)).rejects.toThrow("base indisponible");
  });

  it("« Dernier passage planifié » : écarte les passages `run` marqués « à la main », même marque", async () => {
    mocks.rows = [{ at: "2026-11-14T12:40:00+00:00" }];
    expect(await loadLastAutopilotRunAt()).toBe("2026-11-14T12:40:00+00:00");
    expect(mocks.calls).toEqual([
      { method: "from", args: ["information_agent_autopilot_events"] },
      { method: "select", args: ["at"] },
      { method: "eq", args: ["kind", "run"] },
      { method: "not", args: ["details", "cs", '{"manual":true}'] },
      { method: "order", args: ["at", { ascending: false }] },
      { method: "limit", args: [1] },
    ]);
    mocks.rows = [];
    expect(await loadLastAutopilotRunAt()).toBeNull();
  });

  it("dernier passage qui a examiné la file : planifié, jamais un passage refusé en tête", async () => {
    const run = { at: "2026-11-14T12:40:00+00:00", details: { examined: 0 } };
    mocks.rows = [run];
    expect(await loadLastWorkingAutopilotRun()).toEqual(run);
    expect(mocks.calls.filter(({ method }) => method === "not").map(({ args }) => args)).toEqual([
      ["details", "cs", '{"manual":true}'],
      ["details->examined", "is", null],
    ]);
    mocks.rows = [];
    expect(await loadLastWorkingAutopilotRun()).toBeNull();
  });

  it("garde dans le journal la marque « à la main », l'administrateur et le motif", () => {
    expect(
      sanitizeAutopilotEventDetails({
        manual: true,
        actorId: "admin-2",
        reason: "Premier passage demandé",
        examined: 3,
      }),
    ).toEqual({ manual: true, actorId: "admin-2", reason: "Premier passage demandé", examined: 3 });
  });
});

describe("pilote muet : alerte évaluée par la santé opérationnelle", () => {
  const silenceCalls = () =>
    mocks.rpc.mock.calls.filter(
      ([name]) => name === "sync_information_agent_autopilot_silent_alert",
    );

  it("simulation, plage ouverte, 40 minutes de plage sans passage planifié : l'alerte s'ouvre", async () => {
    mocks.settingsRow = { mode: "simulation", simulation_started_at: "2026-11-02T08:00:00Z" };
    mocks.rows = [{ at: "2026-11-03T08:40:00+00:00" }];
    mocks.rpc.mockResolvedValue({ data: null, error: null });

    await expect(evaluateAutopilotSilence(NOW)).resolves.toEqual({
      state: "silent",
      lastScheduledRunAt: "2026-11-03T08:40:00+00:00",
    });
    expect(silenceCalls()).toEqual([
      [
        "sync_information_agent_autopilot_silent_alert",
        {
          p_active: true,
          p_details: {
            mode: "simulation",
            last_scheduled_run_at: "2026-11-03T08:40:00+00:00",
            silent_after_minutes: 40,
            runbook: "docs/runbooks/information-agent.md, section « Si aucun passage n’a lieu »",
          },
        },
      ],
    ]);
  });

  it("seul un passage lancé à la main : le dernier passage planifié l'écarte, l'alerte s'ouvre", async () => {
    mocks.settingsRow = { mode: "simulation" };
    // La base ne rend aucun passage planifié : le seul passage récent porte la marque « à la main ».
    mocks.rows = [];
    mocks.rpc.mockResolvedValue({ data: null, error: null });

    await expect(evaluateAutopilotSilence(NOW)).resolves.toEqual({
      state: "silent",
      lastScheduledRunAt: null,
    });
    expect(mocks.calls).toContainEqual({
      method: "not",
      args: ["details", "cs", '{"manual":true}'],
    });
    expect(silenceCalls()[0]?.[1]).toMatchObject({ p_active: true });
  });

  it("passage planifié récent ou pilote éteint : l'alerte se referme", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    mocks.settingsRow = { mode: "simulation" };
    mocks.rows = [{ at: "2026-11-03T09:20:00+00:00" }];
    expect((await evaluateAutopilotSilence(NOW)).state).toBe("active");
    mocks.rows = [];
    mocks.settingsRow = { mode: "off" };
    expect((await evaluateAutopilotSilence(NOW)).state).toBe("active");
    expect(silenceCalls().map(([, args]) => (args as { p_active: boolean }).p_active)).toEqual([
      false,
      false,
    ]);
  });

  it("plage fermée (midi, soir, week-end) : rien n'est écrit, l'alerte garde son état", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    mocks.settingsRow = { mode: "simulation" };
    mocks.rows = [];
    for (const now of ["2026-11-03T11:00:00Z", "2026-11-03T17:30:00Z", "2026-11-07T10:00:00Z"]) {
      expect((await evaluateAutopilotSilence(new Date(now))).state).toBe("unknown");
    }
    expect(silenceCalls()).toEqual([]);
  });

  it("une écriture impossible de l'alerte est propagée", async () => {
    mocks.settingsRow = { mode: "simulation" };
    mocks.rpc.mockResolvedValue({ data: null, error: new Error("fonction absente") });
    await expect(evaluateAutopilotSilence(NOW)).rejects.toThrow("fonction absente");
  });
});
