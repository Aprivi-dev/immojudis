import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  deliverOperationalAlertNotifications: vi.fn(),
  evaluateAutopilotSilence: vi.fn(),
  evaluateAutopilotBlockage: vi.fn(),
  evaluateAutopilotNoSend: vi.fn(),
  evaluateAutopilotTechnicalPause: vi.fn(),
  followUpPrivacyRequests: vi.fn(),
  runApprovedErasure: vi.fn(),
  sendDueOperationalAlertDigest: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc },
}));
vi.mock("@/lib/operational-alerts", () => ({
  deliverOperationalAlertNotifications: mocks.deliverOperationalAlertNotifications,
}));
// Résumé du matin : testé dans `operational-alert-digest.test.ts`.
vi.mock("@/lib/operational-alert-digest", () => ({
  sendDueOperationalAlertDigest: mocks.sendDueOperationalAlertDigest,
}));
// Pilote muet : règle et écriture testées dans `autopilot-settings.test.ts`.
vi.mock("@/lib/information-agent/autopilot-settings", () => ({
  evaluateAutopilotSilence: mocks.evaluateAutopilotSilence,
}));

// Mode réel bloqué : testé dans `autopilot-blockage.test.ts`.
vi.mock("@/lib/information-agent/autopilot-blockage", () => ({
  evaluateAutopilotBlockage: mocks.evaluateAutopilotBlockage,
}));

// Mode réel sans envoi : testé dans `autopilot-no-send.test.ts`.
vi.mock("@/lib/information-agent/autopilot-no-send", () => ({
  evaluateAutopilotNoSend: mocks.evaluateAutopilotNoSend,
}));

// Pause technique : testée dans `autopilot-technical-pause.test.ts`.
vi.mock("@/lib/information-agent/autopilot-technical-pause", () => ({
  evaluateAutopilotTechnicalPause: mocks.evaluateAutopilotTechnicalPause,
}));

// Suivi des demandes de droits : testé dans `privacy-request-notifications.test.ts`.
vi.mock("@/lib/privacy-request-notifications", () => ({
  followUpPrivacyRequests: mocks.followUpPrivacyRequests,
}));

// Effacement approuvé : testé dans `privacy-erasure-approval.test.ts`.
vi.mock("@/lib/privacy-erasure-approval", () => ({
  runApprovedErasure: mocks.runApprovedErasure,
}));

import { runMonitoredCron } from "@/lib/cron-jobs";
import { runDataRetention } from "@/lib/data-retention-job";
import { operationalErrorMessage, TransientJobError } from "@/lib/monitored-job.server";
import { evaluateOperationalHealth } from "@/lib/operational-health-job";

describe("operational cron errors", () => {
  beforeEach(() => {
    mocks.evaluateAutopilotSilence.mockResolvedValue({ state: "active", lastScheduledRunAt: null });
    mocks.evaluateAutopilotBlockage.mockResolvedValue({ blocked: false });
    mocks.evaluateAutopilotNoSend.mockResolvedValue({ active: false });
    mocks.evaluateAutopilotTechnicalPause.mockResolvedValue({ paused: false });
    mocks.followUpPrivacyRequests.mockResolvedValue({ evaluation: { overdue: 0 } });
    mocks.runApprovedErasure.mockResolvedValue({ outcome: "none" });
    mocks.sendDueOperationalAlertDigest.mockResolvedValue({ ok: true, sent: 0 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mocks.deliverOperationalAlertNotifications.mockReset();
    mocks.evaluateAutopilotSilence.mockReset();
    mocks.evaluateAutopilotBlockage.mockReset();
    mocks.evaluateAutopilotNoSend.mockReset();
    mocks.evaluateAutopilotTechnicalPause.mockReset();
    mocks.followUpPrivacyRequests.mockReset();
    mocks.runApprovedErasure.mockReset();
    mocks.sendDueOperationalAlertDigest.mockReset();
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

  it.each([
    ["renvoyé en échec", () => Promise.resolve({ ok: false, sent: 0 })],
    ["interrompu", () => Promise.reject(new Error("base injoignable"))],
  ])(
    "un résumé du matin %s ne met pas la tâche en échec, et se lit dans son compte rendu",
    async (_, digest) => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      mocks.rpc.mockResolvedValue({ data: {}, error: null });
      mocks.deliverOperationalAlertNotifications.mockResolvedValue({ configured: true, failed: 0 });
      mocks.sendDueOperationalAlertDigest.mockImplementation(digest);

      await expect(
        evaluateOperationalHealth(new Date("2026-10-09T10:00:00.000Z")),
      ).resolves.toMatchObject({
        alertDigest: { ok: false, sent: 0 },
      });
      expect(mocks.runApprovedErasure).toHaveBeenCalledTimes(1);
    },
  );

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
      informationAgentTechnicalPause: { paused: false },
      informationAgentBlockage: { blocked: false },
      informationAgentNoSend: { active: false },
      informationAgentFollowup: { ok: true },
      privacyRequests: { evaluation: { overdue: 0 } },
      dossierAi: { ok: true },
      stripeWebhook: { ok: true },
      withheldSales: { ok: true },
      informationAgentWithdrawnVisits: { ok: true },
      approvedErasure: { outcome: "none" },
      alertDigest: { ok: true, sent: 0 },
      externalAlerts: {
        channel: "github_actions",
        configured: true,
        claimed: 0,
        delivered: 0,
        failed: 0,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledTimes(9);
    expect(mocks.rpc).toHaveBeenCalledWith("evaluate_information_agent_health", {
      p_now: "2026-10-09T10:00:00.000Z",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("evaluate_dossier_ai_health", {
      p_now: "2026-10-09T10:00:00.000Z",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("evaluate_stripe_webhook_signals", {
      p_now: "2026-10-09T10:00:00.000Z",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("evaluate_withheld_sales_health", {
      p_now: "2026-10-09T10:00:00.000Z",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("evaluate_information_agent_withdrawn_visits", {
      p_now: "2026-10-09T10:00:00.000Z",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("evaluate_information_agent_followup_health", {
      p_now: "2026-10-09T10:00:00.000Z",
    });
    expect(mocks.evaluateAutopilotBlockage).toHaveBeenCalledWith(
      new Date("2026-10-09T10:00:00.000Z"),
    );
    expect(mocks.evaluateAutopilotNoSend).toHaveBeenCalledWith(
      new Date("2026-10-09T10:00:00.000Z"),
    );
    expect(mocks.evaluateAutopilotTechnicalPause).toHaveBeenCalled();
    expect(mocks.evaluateAutopilotSilence).toHaveBeenCalledWith(
      new Date("2026-10-09T10:00:00.000Z"),
    );
    expect(mocks.followUpPrivacyRequests).toHaveBeenCalledWith(
      new Date("2026-10-09T10:00:00.000Z"),
    );
  });

  it("runs the approved erasure after the follow-up and the alerts, and keeps every result when it fails", async () => {
    const order: string[] = [];
    mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    mocks.followUpPrivacyRequests.mockImplementation(async () => {
      await Promise.resolve();
      order.push("follow-up");
      return {};
    });
    mocks.deliverOperationalAlertNotifications.mockImplementation(async () => {
      order.push("alerts");
      return { configured: true, failed: 0 };
    });
    mocks.sendDueOperationalAlertDigest.mockImplementation(async () => {
      order.push("digest");
      return { ok: true, sent: 1 };
    });
    mocks.runApprovedErasure.mockImplementation(async () => {
      order.push("erasure");
      return { outcome: "retry", code: "user_favorites" };
    });

    await expect(evaluateOperationalHealth()).resolves.toMatchObject({
      health: { ok: true },
      withheldSales: { ok: true },
      approvedErasure: { outcome: "retry", code: "user_favorites" },
      externalAlerts: { configured: true, failed: 0 },
    });
    expect(order).toEqual(["follow-up", "alerts", "digest", "erasure"]);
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
   * `run_data_retention` répond `retention` ; une purge dédiée répond ce que `purges` donne sous son nom,
   * sinon un passage sans rien à compter.
   */
  function retentionRpc(retention: unknown, purges: Record<string, unknown> = {}) {
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "run_data_retention"
        ? { data: retention, error: null }
        : (purges[name] ?? { data: null, error: null }),
    );
  }

  const missingFunction = {
    data: null,
    error: { code: "PGRST202", message: "Could not find the function" },
  };

  it("reports a clean data retention run", async () => {
    retentionRpc(
      { user_sale_unlocks: 2 },
      { purge_launch_offer_end_notices: { data: 4, error: null } },
    );

    await expect(runDataRetention(new Date("2026-10-15T10:00:00.000Z"))).resolves.toEqual({
      deleted: {
        user_sale_unlocks: 2,
        launch_offer_end_notices: 4,
        onboarding_email_notices: 0,
        sale_completion_notices: 0,
        dossier_ai_call_outcomes: 0,
        dossier_ai_token_usage_daily: 0,
        dossier_ai_request_outcomes: 0,
        llm_usage_events: 0,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("run_data_retention", {
      p_now: "2026-10-15T10:00:00.000Z",
    });
    // Sans p_now : ces purges ne le prennent pas (PGRST202 sinon).
    expect(mocks.rpc).toHaveBeenCalledWith("purge_launch_offer_end_notices", undefined);
  });

  it("purges the daily token tally of the AI readings, and names it when it fails", async () => {
    retentionRpc({}, { purge_dossier_ai_token_usage: { data: 2, error: null } });
    await expect(runDataRetention(new Date("2027-01-10T04:15:00.000Z"))).resolves.toMatchObject({
      deleted: { dossier_ai_token_usage_daily: 2 },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_dossier_ai_token_usage", {
      p_now: "2027-01-10T04:15:00.000Z",
    });

    retentionRpc({}, { purge_dossier_ai_token_usage: missingFunction });
    await expect(runDataRetention()).rejects.toThrow("purge_dossier_ai_token_usage (PGRST202)");
  });

  it("purges the autopilot journal through its dedicated function, run_data_retention untouched", async () => {
    retentionRpc(
      { user_sale_unlocks: 2 },
      {
        purge_information_agent_autopilot: {
          data: {
            information_agent_autopilot_events: 3,
            information_agent_autopilot_exclusions: 1,
          },
          error: null,
        },
      },
    );

    await expect(runDataRetention()).resolves.toEqual({
      deleted: {
        user_sale_unlocks: 2,
        launch_offer_end_notices: 0,
        onboarding_email_notices: 0,
        sale_completion_notices: 0,
        dossier_ai_call_outcomes: 0,
        dossier_ai_token_usage_daily: 0,
        dossier_ai_request_outcomes: 0,
        llm_usage_events: 0,
        information_agent_autopilot_events: 3,
        information_agent_autopilot_exclusions: 1,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_information_agent_autopilot", undefined);

    retentionRpc(
      {},
      {
        purge_information_agent_autopilot: {
          data: null,
          error: { code: "XX000", message: "boom" },
        },
      },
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
        sale_completion_notices: 0,
        dossier_ai_call_outcomes: 0,
        dossier_ai_token_usage_daily: 0,
        dossier_ai_request_outcomes: 0,
        llm_usage_events: 0,
      },
    });
  });

  it("fails the data retention job when the notice journal purge fails", async () => {
    retentionRpc({ user_sale_unlocks: 2 }, { purge_launch_offer_end_notices: missingFunction });
    await expect(runDataRetention()).rejects.toThrow("purge_launch_offer_end_notices");
  });

  it("purges the onboarding email journal through its dedicated function, and fails when it fails", async () => {
    retentionRpc({}, { purge_onboarding_email_notices: { data: 2, error: null } });
    await expect(runDataRetention()).resolves.toEqual({
      deleted: {
        launch_offer_end_notices: 0,
        onboarding_email_notices: 2,
        sale_completion_notices: 0,
        dossier_ai_call_outcomes: 0,
        dossier_ai_token_usage_daily: 0,
        dossier_ai_request_outcomes: 0,
        llm_usage_events: 0,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_onboarding_email_notices", undefined);

    retentionRpc({}, { purge_onboarding_email_notices: missingFunction });
    await expect(runDataRetention()).rejects.toThrow("purge_onboarding_email_notices");
  });

  it("purges the dossier AI call outcomes through their dedicated function, and fails when it fails", async () => {
    retentionRpc({}, { purge_dossier_ai_call_outcomes: { data: 5, error: null } });
    await expect(runDataRetention(new Date("2026-12-13T04:15:00.000Z"))).resolves.toEqual({
      deleted: {
        launch_offer_end_notices: 0,
        onboarding_email_notices: 0,
        sale_completion_notices: 0,
        dossier_ai_call_outcomes: 5,
        dossier_ai_token_usage_daily: 0,
        dossier_ai_request_outcomes: 0,
        llm_usage_events: 0,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_dossier_ai_call_outcomes", {
      p_now: "2026-12-13T04:15:00.000Z",
    });

    retentionRpc({}, { purge_dossier_ai_call_outcomes: missingFunction });
    await expect(runDataRetention()).rejects.toThrow("purge_dossier_ai_call_outcomes");
  });

  it("purges the daily counts of the AI requests through their dedicated function, and fails when it fails", async () => {
    retentionRpc({}, { purge_dossier_ai_request_outcomes: { data: 3, error: null } });
    await expect(runDataRetention(new Date("2026-12-20T04:15:00.000Z"))).resolves.toEqual({
      deleted: {
        launch_offer_end_notices: 0,
        onboarding_email_notices: 0,
        sale_completion_notices: 0,
        dossier_ai_call_outcomes: 0,
        dossier_ai_token_usage_daily: 0,
        dossier_ai_request_outcomes: 3,
        llm_usage_events: 0,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_dossier_ai_request_outcomes", {
      p_now: "2026-12-20T04:15:00.000Z",
    });

    retentionRpc({}, { purge_dossier_ai_request_outcomes: missingFunction });
    await expect(runDataRetention()).rejects.toThrow(
      "Data retention: purge failed: purge_dossier_ai_request_outcomes (PGRST202).",
    );
  });

  it("clears the followed sale dossiers through their dedicated function, and fails when it fails", async () => {
    retentionRpc(
      { user_sale_unlocks: 1 },
      {
        purge_followed_sale_dossiers: {
          data: {
            followed_sale_dossiers_cleared: 3,
            sale_workspace_dossiers_cleared: 1,
            followed_sale_snapshot_dossiers_cleared: 2,
          },
          error: null,
        },
      },
    );
    await expect(runDataRetention(new Date("2026-12-20T04:15:00.000Z"))).resolves.toEqual({
      deleted: {
        user_sale_unlocks: 1,
        launch_offer_end_notices: 0,
        onboarding_email_notices: 0,
        sale_completion_notices: 0,
        dossier_ai_call_outcomes: 0,
        dossier_ai_token_usage_daily: 0,
        dossier_ai_request_outcomes: 0,
        llm_usage_events: 0,
        followed_sale_dossiers_cleared: 3,
        sale_workspace_dossiers_cleared: 1,
        followed_sale_snapshot_dossiers_cleared: 2,
      },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_followed_sale_dossiers", {
      p_now: "2026-12-20T04:15:00.000Z",
    });

    retentionRpc({}, { purge_followed_sale_dossiers: missingFunction });
    await expect(runDataRetention()).rejects.toThrow(
      "Data retention: purge failed: purge_followed_sale_dossiers (PGRST202).",
    );
  });

  it("purges the expired billing proofs through their dedicated function, and fails when it fails", async () => {
    const billingProofs = {
      sale_unlock_purchases: 1,
      sale_unlock_purchases_never_paid: 2,
      stripe_payment_lifecycle: 3,
      stripe_checkout_access_grants: 4,
    };
    retentionRpc({}, { purge_expired_billing_proofs: { data: billingProofs, error: null } });
    await expect(runDataRetention(new Date("2026-12-20T04:15:00.000Z"))).resolves.toMatchObject({
      deleted: billingProofs,
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_expired_billing_proofs", {
      p_now: "2026-12-20T04:15:00.000Z",
    });

    retentionRpc({}, { purge_expired_billing_proofs: missingFunction });
    await expect(runDataRetention()).rejects.toThrow(
      "Data retention: purge failed: purge_expired_billing_proofs (PGRST202).",
    );
  });

  it("purges the journal of the model calls, and names it when it fails", async () => {
    retentionRpc({}, { purge_llm_usage_events: { data: 7, error: null } });
    await expect(runDataRetention(new Date("2027-07-04T04:15:00.000Z"))).resolves.toMatchObject({
      deleted: { llm_usage_events: 7 },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("purge_llm_usage_events", {
      p_now: "2027-07-04T04:15:00.000Z",
    });

    retentionRpc({}, { purge_llm_usage_events: missingFunction });
    await expect(runDataRetention()).rejects.toThrow(
      "Data retention: purge failed: purge_llm_usage_events (PGRST202).",
    );
  });

  it("runs every dedicated purge after one fails, and names all the failures with their code", async () => {
    retentionRpc(
      { purge_errors: { purge_sale_unlocks: "57014" } },
      {
        purge_launch_offer_end_notices: missingFunction,
        purge_followed_sale_dossiers: {
          data: null,
          error: { code: "55P03", message: "canceling statement due to lock timeout" },
        },
      },
    );

    const failure = await runDataRetention().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(TransientJobError);
    expect((failure as Error).message).toBe(
      "Data retention: purge failed: purge_sale_unlocks (57014), purge_launch_offer_end_notices (PGRST202), purge_followed_sale_dossiers (55P03).",
    );
    expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual([
      "run_data_retention",
      "purge_launch_offer_end_notices",
      "purge_onboarding_email_notices",
      "purge_sale_completion_notices",
      "purge_information_agent_autopilot",
      "purge_dossier_ai_call_outcomes",
      "purge_dossier_ai_token_usage",
      "purge_dossier_ai_request_outcomes",
      "purge_followed_sale_dossiers",
      "purge_expired_billing_proofs",
      "purge_llm_usage_events",
    ]);
  });

  it("still clears the followed sale dossiers when run_data_retention itself fails", async () => {
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "run_data_retention"
        ? {
            data: null,
            error: { code: "57014", message: "canceling statement due to user request" },
          }
        : { data: null, error: null },
    );

    await expect(runDataRetention(new Date("2026-12-20T04:15:00.000Z"))).rejects.toThrow(
      "Data retention: purge failed: run_data_retention (57014).",
    );
    expect(mocks.rpc).toHaveBeenCalledWith("purge_followed_sale_dossiers", {
      p_now: "2026-12-20T04:15:00.000Z",
    });
  });

  it("keeps the retry of a transient failure, although the message only names the purge", async () => {
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "run_data_retention"
        ? { data: null, error: { code: "", message: "TypeError: fetch failed" } }
        : { data: null, error: null },
    );

    const failure = await runDataRetention().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(TransientJobError);
    expect((failure as Error).message).toBe("Data retention: purge failed: run_data_retention.");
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
