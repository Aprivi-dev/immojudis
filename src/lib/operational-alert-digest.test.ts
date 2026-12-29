import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lastSuccess: null as string | null,
  alerts: [] as Array<Record<string, unknown>>,
  readError: null as { message: string } | null,
  or: vi.fn(),
  send: vi.fn(),
  runs: [] as string[],
}));

vi.mock("@/lib/send-tracked-email", () => ({ sendTrackedEmail: mocks.send }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from(table: string) {
      const builder: Record<string, unknown> = {};
      for (const name of ["select", "eq", "order", "update", "lt"]) builder[name] = () => builder;
      builder.or = (filter: string) => {
        mocks.or(filter);
        return Promise.resolve({ data: mocks.alerts, error: mocks.readError });
      };
      builder.limit = async () => ({
        data: mocks.lastSuccess ? [{ started_at: mocks.lastSuccess }] : [],
        error: table === "operational_job_runs" ? null : { message: "inattendu" },
      });
      builder.then = (resolve: (value: unknown) => void) => resolve({ data: [], error: null });
      return builder;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === "finish_operational_job_run") mocks.runs.push(String(args.p_status));
      return { data: "run-1", error: null };
    },
  },
}));

import { ResendRejectedError } from "@/lib/resend-limits";
import {
  buildOperationalAlertDigestMessage,
  loadOperationalAlertDigest,
  sendDueOperationalAlertDigest,
} from "@/lib/operational-alert-digest";

const ENV = {
  RESEND_API_KEY: "re_test",
  ALERT_EMAIL_FROM: "alertes@immojudis.test",
  OPERATIONS_ALERT_EMAIL_TO: "un@immojudis.test, deux@immojudis.test",
  SITE_URL: "https://immojudis.test",
};
/** 7 h 15 à Paris, l'hiver. */
const MORNING = new Date("2026-12-29T06:15:00Z");
const YESTERDAY = "2026-12-28T06:00:20Z";
const alert = (over: Record<string, unknown>) => ({
  alert_key: "cron.stale",
  severity: "critical",
  status: "open",
  first_seen_at: "2026-12-01T10:00:00Z",
  reopened_at: null,
  resolved_at: null,
  ...over,
});
const OPENED = alert({
  alert_key: "refresh_queue.stale",
  severity: "warning",
  reopened_at: "2026-12-28T13:30:00Z",
});
const CLOSED = alert({ status: "resolved", resolved_at: "2026-12-28T16:00:00Z" });
const STILL = alert({ alert_key: "dvf.freshness", severity: "warning" });

const run = (now = MORNING, env: Record<string, string | undefined> = ENV) =>
  sendDueOperationalAlertDigest({ now, env });

beforeEach(() => {
  mocks.lastSuccess = YESTERDAY;
  mocks.alerts = [STILL, CLOSED, OPENED];
  mocks.readError = null;
  mocks.runs = [];
  mocks.or.mockReset();
  mocks.send.mockReset().mockResolvedValue({ id: "email-1" });
  for (const level of ["info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => undefined);
});

describe("résumé quotidien des alertes d'exploitation", () => {
  it("range ce qui s'est ouvert, ce qui s'est fermé et ce qui reste ouvert, sans clé technique", async () => {
    const content = await loadOperationalAlertDigest(YESTERDAY);
    const message = buildOperationalAlertDigestMessage(content, {
      from: "a@immojudis.test",
      to: "b@immojudis.test",
      appUrl: ENV.SITE_URL,
    });
    expect(message.subject).toBe(
      "[Immojudis] Alertes du matin : 1 nouvelle, 1 refermée, 1 toujours ouverte",
    );
    expect(message.text).toBe(
      [
        "Alertes du matin",
        "",
        "Nouvelles alertes (1) :",
        "- Avertissement : Demandes d’actualisation des fiches en attente. Ouverte le 28 décembre 2026 à 14 h 30. À voir dans « Opérations ».",
        "",
        "Alertes refermées (1) :",
        "- Critique : Tâches planifiées en retard. Ouverte le 1er décembre 2026 à 11 h 00, refermée le 28 décembre 2026 à 17 h 00.",
        "",
        "Alertes toujours ouvertes (1) :",
        "- Avertissement : Données de ventes de référence (DVF) à actualiser. Ouverte le 1er décembre 2026 à 11 h 00. À voir dans « Configuration ».",
        "",
        "Voir les alertes ouvertes : https://immojudis.test/admin",
        "",
        "Ce message dit ce qui a changé depuis le 28 décembre 2026 à 7 h 00. Une alerte critique qui s’ouvre est envoyée tout de suite, sans attendre ce résumé.",
      ].join("\n"),
    );
    for (const { alert_key: key } of mocks.alerts)
      expect(`${message.subject}${message.text}${message.html}`).not.toContain(key);
  });

  it("met les alertes critiques en premier", async () => {
    mocks.alerts = [STILL, alert({ alert_key: "stripe.webhook.unhealthy" })];
    const { stillOpen } = await loadOperationalAlertDigest(YESTERDAY);
    expect(stillOpen.map(({ severity }) => severity)).toEqual(["critical", "warning"]);
  });

  it("part une fois à chaque adresse et note le passage", async () => {
    await expect(run()).resolves.toEqual({ ok: true, sent: 2 });
    expect(mocks.send.mock.calls.map(([input]) => input.idempotencyKey)).toEqual([
      "operational-alert-digest-2026-12-29-un@immojudis.test",
      "operational-alert-digest-2026-12-29-deux@immojudis.test",
    ]);
    expect(mocks.runs).toEqual(["success"]);
    expect(mocks.or).toHaveBeenCalledWith(`status.eq.open,resolved_at.gte.${YESTERDAY}`);
  });

  it.each([
    ["avant 7 heures à Paris", new Date("2026-12-29T05:45:00Z"), YESTERDAY],
    ["déjà parti aujourd'hui", new Date("2026-12-29T15:00:00Z"), "2026-12-29T06:00:20Z"],
  ])("ne fait rien %s", async (_, now, lastSuccess) => {
    mocks.lastSuccess = lastSuccess;
    await expect(run(now)).resolves.toEqual({ ok: true, sent: 0 });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.runs).toEqual([]);
  });

  it.each([
    // Passage à l'heure d'été, puis à l'heure d'hiver.
    ["2027-03-28T04:59:00Z", 0],
    ["2027-03-28T05:00:00Z", 2],
    ["2027-10-31T05:59:00Z", 0],
    ["2027-10-31T06:00:00Z", 2],
  ])("part à 7 heures à Paris les jours de changement d'heure (%s)", async (now, sent) => {
    await expect(run(new Date(now))).resolves.toEqual({ ok: true, sent });
  });

  it("n'écrit pas quand il n'y a rien à dire, et le passage compte", async () => {
    mocks.alerts = [];
    await expect(run()).resolves.toEqual({ ok: true, sent: 0 });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.runs).toEqual(["success"]);
  });

  it("ne fait rien sans adresse réglée", async () => {
    await expect(run(MORNING, { ...ENV, OPERATIONS_ALERT_EMAIL_TO: undefined })).resolves.toEqual({
      ok: true,
      sent: 0,
    });
    expect(mocks.runs).toEqual([]);
  });

  it("un envoi en échec n'arrête pas les autres et laisse le résumé à refaire", async () => {
    mocks.send.mockRejectedValueOnce(new ResendRejectedError(500, "panne"));
    await expect(run()).resolves.toMatchObject({ ok: false });
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.runs).toEqual(["failed"]);
  });

  it("au nouvel essai, une adresse déjà servie (409) ne bloque pas le résumé", async () => {
    mocks.send.mockRejectedValueOnce(new ResendRejectedError(409, "clé déjà utilisée"));
    await expect(run()).resolves.toEqual({ ok: true, sent: 1 });
    expect(mocks.runs).toEqual(["success"]);
  });

  it("après un jour sans succès, remonte au dernier résumé parti", async () => {
    mocks.lastSuccess = "2026-12-26T06:00:20Z";
    await run();
    expect(mocks.or).toHaveBeenCalledWith("status.eq.open,resolved_at.gte.2026-12-26T06:00:20Z");
  });

  it("une lecture en échec laisse le résumé à refaire", async () => {
    mocks.readError = { message: "base injoignable" };
    await expect(run()).resolves.toMatchObject({ ok: false });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.runs).toEqual(["failed"]);
  });
});
