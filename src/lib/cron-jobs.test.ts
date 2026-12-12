import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  deliverOperationalAlertNotifications: vi.fn(),
  evaluateAutopilotSilence: vi.fn(),
  followUpPrivacyRequests: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc },
}));
vi.mock("@/lib/operational-alerts", () => ({
  deliverOperationalAlertNotifications: mocks.deliverOperationalAlertNotifications,
}));
// Pilote muet : règle et écriture testées dans `autopilot-settings.test.ts`.
vi.mock("@/lib/information-agent/autopilot-settings", () => ({
  evaluateAutopilotSilence: mocks.evaluateAutopilotSilence,
}));

// Suivi des demandes de droits : testé dans `privacy-request-notifications.test.ts`.
vi.mock("@/lib/privacy-request-notifications", () => ({
  followUpPrivacyRequests: mocks.followUpPrivacyRequests,
}));

import { runMonitoredCron } from "@/lib/cron-jobs";
import { runDataRetention } from "@/lib/data-retention-job";
import { operationalErrorMessage } from "@/lib/monitored-job.server";
import { evaluateOperationalHealth } from "@/lib/operational-health-job";

describe("operational cron errors", () => {
  beforeEach(() => {
    mocks.evaluateAutopilotSilence.mockResolvedValue({ state: "active", lastScheduledRunAt: null });
    mocks.followUpPrivacyRequests.mockResolvedValue({ evaluation: { overdue: 0 } });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mocks.deliverOperationalAlertNotifications.mockReset();
    mocks.evaluateAutopilotSilence.mockReset();
    mocks.followUpPrivacyRequests.mockReset();
    mocks.rpc.mockReset();
    delete process.env.CRON_SECRET;
  });

  it("preserves structured PostgREST errors for operators", () => {
    expect(
      operationalErrorMessage({
        message: "permission denied for table user_profiles",
        details: "service_role cannot select rows",
        hint: null,
        code: "42501",
      }),
    ).toBe("permission denied for table user_profiles · service_role cannot select rows · 42501");
  });

  it("keeps a safe fallback for opaque failures", () => {
    expect(operationalErrorMessage({ unexpected: true })).toBe("Scheduled job failed");
  });

  it("fails health when no external alert channel is configured", async () => {
    mocks.rpc.mockResolvedValue({ data: {}, error: null });
    mocks.deliverOperationalAlertNotifications.mockResolvedValue({
      channel: null,
      configured: false,
      claimed: 0,
      delivered: 0,
      failed: 0,
    });

    await expect(evaluateOperationalHealth(new Date("2026-10-09T10:00:00.000Z"))).rejects.toThrow(
      "No external operational alert channel is configured.",
    );
    expect(mocks.deliverOperationalAlertNotifications).toHaveBeenCalledTimes(1);
  });

  it("fails health when an external alert delivery fails", async () => {
    mocks.rpc.mockResolvedValue({ data: {}, error: null });
    mocks.deliverOperationalAlertNotifications.mockResolvedValue({
      channel: "github_actions",
      configured: true,
      claimed: 2,
      delivered: 1,
      failed: 1,
    });

    await expect(evaluateOperationalHealth(new Date("2026-10-09T10:00:00.000Z"))).rejects.toThrow(
      "1 external operational alert delivery(ies) failed.",
    );
  });

  it("returns health data when the existing alert channel is configured", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    mocks.deliverOperationalAlertNotifications.mockResolvedValue({
      channel: "github_actions",
      configured: true,
      claimed: 0,
      delivered: 0,
      failed: 0,
    });

    await expect(evaluateOperationalHealth(new Date("2026-10-09T10:00:00.000Z"))).resolves.toEqual({
      health: { ok: true },
      valuation: { ok: true },
      pipeline: { ok: true },
      informationAgent: { ok: true },
      informationAgentAutopilot: { state: "active", lastScheduledRunAt: null },
      privacyRequests: { evaluation: { overdue: 0 } },
      dossierAi: { ok: true },
      externalAlerts: {
        channel: "github_actions",
        configured: true,
        claimed: 0,
        delivered: 0,
        failed: 0,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledTimes(5);
    expect(mocks.rpc).toHaveBeenCalledWith("evaluate_information_agent_health", {
      p_now: "2026-10-09T10:00:00.000Z",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("evaluate_dossier_ai_health", {
      p_now: "2026-10-09T10:00:00.000Z",
    });
    expect(mocks.evaluateAutopilotSilence).toHaveBeenCalledWith(
      new Date("2026-10-09T10:00:00.000Z"),
    );
    expect(mocks.followUpPrivacyRequests).toHaveBeenCalledWith(
      new Date("2026-10-09T10:00:00.000Z"),
    );
  });

  it("fails when the privacy-request follow-up fails, and still delivers the alerts", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    mocks.deliverOperationalAlertNotifications.mockResolvedValue({
      channel: "github_actions",
      configured: true,
      claimed: 0,
      delivered: 0,
      failed: 0,
    });
    mocks.followUpPrivacyRequests.mockRejectedValue(new Error("privacy requests unreadable"));

    await expect(evaluateOperationalHealth(new Date("2026-10-09T10:00:00.000Z"))).rejects.toThrow(
      "privacy requests unreadable",
    );
    expect(mocks.deliverOperationalAlertNotifications).toHaveBeenCalledTimes(1);
  });

  it("fails when the autopilot silence evaluation fails, and still delivers the alerts", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    mocks.deliverOperationalAlertNotifications.mockResolvedValue({
      channel: "github_actions",
      configured: true,
      claimed: 0,
      delivered: 0,
      failed: 0,
    });
    mocks.evaluateAutopilotSilence.mockRejectedValue(new Error("autopilot settings unreadable"));

    await expect(evaluateOperationalHealth(new Date("2026-10-09T10:00:00.000Z"))).rejects.toThrow(
      "autopilot settings unreadable",
    );
    expect(mocks.deliverOperationalAlertNotifications).toHaveBeenCalledTimes(1);
  });

  it("fails when any evaluation fails, but not before the dossier AI migration", async () => {
    mocks.deliverOperationalAlertNotifications.mockResolvedValue({
      channel: "github_actions",
      configured: true,
      claimed: 0,
      delivered: 0,
      failed: 0,
    });
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "evaluate_information_agent_health"
        ? { data: null, error: { code: "PGRST202", message: "Could not find the function" } }
        : { data: { ok: true }, error: null },
    );
    await expect(evaluateOperationalHealth(new Date("2026-10-09T10:00:00.000Z"))).rejects.toThrow(
      "Could not find the function",
    );

    mocks.rpc.mockImplementation(async (name: string) =>
      name === "evaluate_operational_health"
        ? { data: null, error: { code: "XX000", message: "boom" } }
        : { data: { ok: true }, error: null },
    );
    await expect(evaluateOperationalHealth(new Date("2026-10-09T10:00:00.000Z"))).rejects.toThrow(
      "boom",
    );

    mocks.deliverOperationalAlertNotifications.mockClear();
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "evaluate_dossier_ai_health"
        ? {
            data: null,
            error: { code: "PGRST202", message: "Could not find evaluate_dossier_ai_health" },
          }
        : { data: { ok: true }, error: null },
    );
    await expect(
      evaluateOperationalHealth(new Date("2026-10-09T10:00:00.000Z")),
    ).resolves.toMatchObject({ dossierAi: "migration_pending" });
    expect(mocks.deliverOperationalAlertNotifications).toHaveBeenCalledTimes(1);
  });

  it("fails when the dossier AI evaluation fails for any reason other than a pending migration", async () => {
    mocks.deliverOperationalAlertNotifications.mockResolvedValue({
      channel: "github_actions",
      configured: true,
      claimed: 0,
      delivered: 0,
      failed: 0,
    });
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "evaluate_dossier_ai_health"
        ? { data: null, error: { code: "42501", message: "permission denied" } }
        : { data: { ok: true }, error: null },
    );

    await expect(evaluateOperationalHealth(new Date("2026-10-09T10:00:00.000Z"))).rejects.toThrow(
      "permission denied",
    );
    expect(mocks.deliverOperationalAlertNotifications).toHaveBeenCalledTimes(1);
  });

  /**
   * `run_data_retention` répond `retention` ; la purge du journal du préavis répond `noticePurge`, celle
   * du journal de l'email de prise en main `onboardingPurge`, celle des issues des appels au modèle
   * `dossierAiPurge`, celle de « Mon dossier » des ventes suivies `followedDossierPurge`.
   */
  function retentionRpc(
    retention: unknown,
    noticePurge: unknown = { data: 0, error: null },
    autopilotPurge: unknown = { data: {}, error: null },
    onboardingPurge: unknown = { data: 0, error: null },
    dossierAiPurge: unknown = { data: 0, error: null },
    followedDossierPurge: unknown = { data: {}, error: null },
  ) {
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "purge_launch_offer_end_notices"
        ? noticePurge
        : name === "purge_information_agent_autopilot"
          ? autopilotPurge
          : name === "purge_onboarding_email_notices"
            ? onboardingPurge
            : name === "purge_dossier_ai_call_outcomes"
              ? dossierAiPurge
              : name === "purge_followed_sale_dossiers"
                ? followedDossierPurge
                : { data: retention, error: null },
    );
  }

  it("reports a clean data retention run", async () => {
    retentionRpc({ user_sale_unlocks: 2 }, { data: 4, error: null });

    await expect(runDataRetention(new Date("2026-10-15T10:00:00.000Z"))).resolves.toEqual({
      deleted: {
        user_sale_unlocks: 2,
        launch_offer_end_notices: 4,
        onboarding_email_notices: 0,
        dossier_ai_call_outcomes: 0,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("run_data_retention", {
      p_now: "2026-10-15T10:00:00.000Z",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_launch_offer_end_notices");
  });

  it("purges the autopilot journal through its dedicated function, run_data_retention untouched", async () => {
    retentionRpc(
      { user_sale_unlocks: 2 },
      { data: 0, error: null },
      {
        data: { information_agent_autopilot_events: 3, information_agent_autopilot_exclusions: 1 },
        error: null,
      },
    );

    await expect(runDataRetention()).resolves.toEqual({
      deleted: {
        user_sale_unlocks: 2,
        launch_offer_end_notices: 0,
        onboarding_email_notices: 0,
        dossier_ai_call_outcomes: 0,
        information_agent_autopilot_events: 3,
        information_agent_autopilot_exclusions: 1,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_information_agent_autopilot");

    retentionRpc(
      {},
      { data: 0, error: null },
      { data: null, error: { code: "XX000", message: "boom" } },
    );
    await expect(runDataRetention()).rejects.toThrow("purge_information_agent_autopilot");
  });

  it("fails the data retention job when an isolated purge failed", async () => {
    retentionRpc({ information_agent_contacts: 3, purge_errors: { purge_sale_unlocks: "57014" } });

    await expect(runDataRetention()).rejects.toThrow(
      "Data retention: purge failed: purge_sale_unlocks (57014).",
    );
  });

  it("ignores an empty purge_errors report", async () => {
    retentionRpc({ purge_errors: {} });

    await expect(runDataRetention()).resolves.toEqual({
      deleted: {
        purge_errors: {},
        launch_offer_end_notices: 0,
        onboarding_email_notices: 0,
        dossier_ai_call_outcomes: 0,
      },
    });
  });

  it("fails the data retention job when the notice journal purge fails", async () => {
    retentionRpc(
      { user_sale_unlocks: 2 },
      { data: null, error: { code: "PGRST202", message: "Could not find the function" } },
    );
    await expect(runDataRetention()).rejects.toThrow("purge_launch_offer_end_notices");
  });

  it("purges the onboarding email journal through its dedicated function, and fails when it fails", async () => {
    retentionRpc({}, { data: 0, error: null }, { data: {}, error: null }, { data: 2, error: null });
    await expect(runDataRetention()).resolves.toEqual({
      deleted: {
        launch_offer_end_notices: 0,
        onboarding_email_notices: 2,
        dossier_ai_call_outcomes: 0,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_onboarding_email_notices");

    retentionRpc(
      {},
      { data: 0, error: null },
      { data: {}, error: null },
      { data: null, error: { code: "PGRST202", message: "Could not find the function" } },
    );
    await expect(runDataRetention()).rejects.toThrow("purge_onboarding_email_notices");
  });

  it("purges the dossier AI call outcomes through their dedicated function, and fails when it fails", async () => {
    retentionRpc(
      {},
      { data: 0, error: null },
      { data: {}, error: null },
      { data: 0, error: null },
      { data: 5, error: null },
    );
    await expect(runDataRetention(new Date("2026-12-13T04:15:00.000Z"))).resolves.toEqual({
      deleted: {
        launch_offer_end_notices: 0,
        onboarding_email_notices: 0,
        dossier_ai_call_outcomes: 5,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_dossier_ai_call_outcomes", {
      p_now: "2026-12-13T04:15:00.000Z",
    });

    retentionRpc(
      {},
      { data: 0, error: null },
      { data: {}, error: null },
      { data: 0, error: null },
      { data: null, error: { code: "PGRST202", message: "Could not find the function" } },
    );
    await expect(runDataRetention()).rejects.toThrow("purge_dossier_ai_call_outcomes");
  });

  it("clears the followed sale dossiers through their dedicated function, and fails when it fails", async () => {
    retentionRpc(
      { user_sale_unlocks: 1 },
      { data: 0, error: null },
      { data: {}, error: null },
      { data: 0, error: null },
      { data: 0, error: null },
      {
        data: { followed_sale_dossiers_cleared: 3, followed_sale_snapshot_dossiers_cleared: 2 },
        error: null,
      },
    );
    await expect(runDataRetention(new Date("2026-12-20T04:15:00.000Z"))).resolves.toEqual({
      deleted: {
        user_sale_unlocks: 1,
        launch_offer_end_notices: 0,
        onboarding_email_notices: 0,
        dossier_ai_call_outcomes: 0,
        followed_sale_dossiers_cleared: 3,
        followed_sale_snapshot_dossiers_cleared: 2,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_followed_sale_dossiers", {
      p_now: "2026-12-20T04:15:00.000Z",
    });

    retentionRpc(
      {},
      { data: 0, error: null },
      { data: {}, error: null },
      { data: 0, error: null },
      { data: 0, error: null },
      { data: null, error: { code: "PGRST202", message: "Could not find the function" } },
    );
    await expect(runDataRetention()).rejects.toThrow(
      "Data retention: purge failed: purge_followed_sale_dossiers.",
    );
  });

  it("rejects unauthorized calls with a safe request id and a structured log", async () => {
    process.env.CRON_SECRET = "cron-test-secret";
    const warningLog = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const handler = vi.fn();

    const response = await runMonitoredCron(
      new Request("https://example.test/api/cron/test", {
        headers: { "x-request-id": "unsafe request id" },
      }),
      "test-job",
      handler,
    );
    const body = await response.json();
    const log = JSON.parse(String(warningLog.mock.calls[0]?.[0]));

    expect(response.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    expect(body.requestId).toBe(response.headers.get("x-request-id"));
    expect(body.requestId).not.toContain("unsafe request id");
    expect(log).toMatchObject({
      scope: "cron",
      requestId: body.requestId,
      jobName: "test-job",
      status: 401,
      outcome: "unauthorized",
    });
    expect(log.durationMs).toEqual(expect.any(Number));
  });
});
