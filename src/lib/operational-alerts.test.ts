import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { OPERATIONAL_ALERT_IDENTIFIERS_KEY } from "@/lib/operational-alert-identifiers";
import {
  buildOperationalAlertEmail,
  deliverOperationalAlertNotifications,
  isDailyReminder,
  resolveOperationalAlertDeliveryConfig,
  resolveOperationalAlertEmailConfig,
  type OperationalAlertNotification,
} from "@/lib/operational-alerts";

const alert = {
  alert_key: "cron.stale",
  category: "cron",
  severity: "critical" as const,
  event_type: "opened" as const,
  details: { stale_jobs: ["sale-change-monitor"] },
  notification_version: 2,
  first_seen_at: "2026-07-27T10:00:00.000Z",
  last_seen_at: "2026-07-27T10:15:00.000Z",
  resolved_at: null,
} satisfies OperationalAlertNotification;

function rpcClient(alerts: OperationalAlertNotification[] = [alert]) {
  const rpc = vi
    .fn()
    .mockResolvedValueOnce({ data: alerts, error: null })
    .mockResolvedValue({ data: null, error: null });
  return { rpc };
}

describe("operational alert delivery", () => {
  it("uses the existing GitHub Actions token as an external alert channel", () => {
    expect(
      resolveOperationalAlertDeliveryConfig({ GITHUB_SCROLL_TOKEN: "github-token" }),
    ).toMatchObject({
      channel: "github_actions",
      repository: "Aprivi-dev/immojudis",
      workflow: "operational-alert.yml",
      ref: "main",
    });
  });

  it("prefers a configured HTTPS webhook", () => {
    expect(
      resolveOperationalAlertDeliveryConfig({
        OPERATIONS_ALERT_WEBHOOK_URL: "https://alerts.example.test/immojudis",
        OPERATIONS_ALERT_WEBHOOK_SECRET: "secret",
        GITHUB_SCROLL_TOKEN: "github-token",
      }),
    ).toMatchObject({
      channel: "webhook",
      url: "https://alerts.example.test/immojudis",
      secret: "secret",
    });
  });

  it("rejects an insecure webhook before claiming alerts", async () => {
    const client = rpcClient();
    await expect(
      deliverOperationalAlertNotifications({
        client,
        env: { OPERATIONS_ALERT_WEBHOOK_URL: "http://alerts.example.test/immojudis" },
      }),
    ).rejects.toThrow("must be an HTTPS URL");
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it("dispatches and acknowledges a GitHub Actions alert", async () => {
    const client = rpcClient();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));

    await expect(
      deliverOperationalAlertNotifications({
        client,
        env: {
          GITHUB_SCROLL_TOKEN: "github-token",
          VERCEL_ENV: "production",
        },
        fetchImpl,
        now: new Date("2026-07-27T10:20:00.000Z"),
      }),
    ).resolves.toEqual({
      channel: "github_actions",
      configured: true,
      claimed: 1,
      delivered: 1,
      failed: 0,
    });

    const [, request] = fetchImpl.mock.calls[0];
    expect(JSON.parse(String(request?.body))).toMatchObject({
      ref: "main",
      inputs: {
        alert_key: "cron.stale",
        event_type: "opened",
        severity: "critical",
      },
    });
    // Le diagnostic (identifiants Stripe, de comptes…) ne part pas vers le workflow du dépôt public.
    expect(JSON.parse(String(request?.body)).inputs).not.toHaveProperty("details");
    expect(String(request?.body)).not.toContain("sale-change-monitor");
    expect(client.rpc).toHaveBeenLastCalledWith(
      "complete_operational_alert_notification",
      expect.objectContaining({
        p_alert_key: "cron.stale",
        p_notification_version: 2,
        p_success: true,
      }),
    );
  });

  it("dispatches an aggravated incident to GitHub Actions as escalated", async () => {
    const client = rpcClient([{ ...alert, event_type: "escalated", notification_version: 3 }]);
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));

    await expect(
      deliverOperationalAlertNotifications({
        client,
        env: { GITHUB_SCROLL_TOKEN: "github-token" },
        fetchImpl,
      }),
    ).resolves.toMatchObject({ delivered: 1, failed: 0 });
    const [, request] = fetchImpl.mock.calls[0];
    expect(JSON.parse(String(request?.body)).inputs).toMatchObject({
      alert_key: "cron.stale",
      event_type: "escalated",
    });
    expect(client.rpc).toHaveBeenLastCalledWith(
      "complete_operational_alert_notification",
      expect.objectContaining({ p_notification_version: 3, p_success: true }),
    );
  });

  it("records a retryable failure when the external endpoint rejects delivery", async () => {
    const client = rpcClient();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));

    await expect(
      deliverOperationalAlertNotifications({
        client,
        env: { GITHUB_SCROLL_TOKEN: "github-token" },
        fetchImpl,
      }),
    ).resolves.toMatchObject({ delivered: 0, failed: 1 });
    expect(client.rpc).toHaveBeenLastCalledWith(
      "complete_operational_alert_notification",
      expect.objectContaining({
        p_success: false,
        p_error_message: "External alert endpoint returned HTTP 503.",
      }),
    );
  });

  it("posts the details to the webhook without the identifiers key", async () => {
    const client = rpcClient([
      {
        ...alert,
        details: {
          stale_job_count: 1,
          stale_jobs: ["sale-change-monitor"],
          [OPERATIONAL_ALERT_IDENTIFIERS_KEY]: [{ subscription: "sub_secret_1", user: "user-9" }],
        },
      },
    ]);
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));

    await expect(
      deliverOperationalAlertNotifications({
        client,
        env: { OPERATIONS_ALERT_WEBHOOK_URL: "https://alerts.example.test/immojudis" },
        fetchImpl,
      }),
    ).resolves.toMatchObject({ channel: "webhook", delivered: 1 });
    const [, request] = fetchImpl.mock.calls[0];
    const body = String(request?.body);
    expect(JSON.parse(body).details).toEqual({
      stale_job_count: 1,
      stale_jobs: ["sale-change-monitor"],
    });
    expect(body).not.toContain("sub_secret_1");
    expect(body).not.toContain("user-9");
  });

  it("does not claim alerts when no external channel is configured", async () => {
    const client = rpcClient();
    await expect(deliverOperationalAlertNotifications({ client, env: {} })).resolves.toMatchObject({
      configured: false,
      claimed: 0,
    });
    expect(client.rpc).not.toHaveBeenCalled();
  });
});

describe("operational alert email (second channel)", () => {
  const resend = { RESEND_API_KEY: "re_test_key", ALERT_EMAIL_FROM: "alertes@immojudis.test" };
  const github = { GITHUB_SCROLL_TOKEN: "github-token", VERCEL_ENV: "production" };
  const ok = () => new Response(JSON.stringify({ id: "email-1" }), { status: 200 });

  function routedFetch(routes: { github?: Response; resend?: Response }) {
    return vi.fn<typeof fetch>(async (input) => {
      if (new URL(String(input)).hostname === "api.resend.com") return routes.resend ?? ok();
      return routes.github ?? new Response(null, { status: 204 });
    });
  }
  const callsTo = (fetchImpl: ReturnType<typeof routedFetch>, host: string) =>
    fetchImpl.mock.calls.filter(([input]) => new URL(String(input)).hostname === host);

  it("sends nothing and says nothing without OPERATIONS_ALERT_EMAIL_TO", async () => {
    const fetchImpl = routedFetch({});
    const summary = await deliverOperationalAlertNotifications({
      client: rpcClient(),
      env: { ...github, ...resend },
      fetchImpl,
    });

    expect(callsTo(fetchImpl, "api.resend.com")).toHaveLength(0);
    expect(summary).toEqual({
      channel: "github_actions",
      configured: true,
      claimed: 1,
      delivered: 1,
      failed: 0,
    });
    expect(resolveOperationalAlertEmailConfig({ ...resend })).toBeNull();
  });

  it("emails the owner next to the GitHub dispatch, once per incident version", async () => {
    const fetchImpl = routedFetch({});
    const summary = await deliverOperationalAlertNotifications({
      client: rpcClient(),
      env: { ...github, ...resend, OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" },
      fetchImpl,
    });

    expect(summary).toMatchObject({
      channel: "github_actions",
      delivered: 1,
      failed: 0,
      email: { sent: 1, failed: 0, deferred: 0 },
    });
    expect(callsTo(fetchImpl, "api.github.com")).toHaveLength(1);
    const [[, request]] = callsTo(fetchImpl, "api.resend.com");
    const headers = request?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer re_test_key");
    expect(headers["idempotency-key"]).toBe("immojudis-ops-alert-cron.stale-2-owner@example.test");
    const payload = JSON.parse(String(request?.body));
    expect(payload).toMatchObject({
      from: "alertes@immojudis.test",
      to: ["owner@example.test"],
      subject: "[Immojudis] Nouvelle alerte critique : Tâches planifiées en retard",
    });
    expect(payload.text).toContain("Référence : cron.stale");
    expect(payload.text).toContain("stale_jobs");
    // Ni secret ni jeton dans le message.
    expect(JSON.stringify(payload)).not.toMatch(/re_test_key|github-token/);
  });

  it("never fails the incident because the email failed when the primary channel delivered", async () => {
    const client = rpcClient();
    const fetchImpl = routedFetch({ resend: new Response("{}", { status: 500 }) });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const summary = await deliverOperationalAlertNotifications({
      client,
      env: { ...github, ...resend, OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" },
      fetchImpl,
    });

    expect(summary).toMatchObject({
      delivered: 1,
      failed: 0,
      email: { sent: 0, failed: 1, deferred: 0 },
    });
    expect(client.rpc).toHaveBeenLastCalledWith(
      "complete_operational_alert_notification",
      expect.objectContaining({ p_success: true }),
    );
  });

  it("still emails the owner when the GitHub dispatch fails, and the incident is retried", async () => {
    const client = rpcClient();
    const fetchImpl = routedFetch({ github: new Response(null, { status: 503 }) });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const summary = await deliverOperationalAlertNotifications({
      client,
      env: { ...github, ...resend, OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" },
      fetchImpl,
    });

    expect(callsTo(fetchImpl, "api.resend.com")).toHaveLength(1);
    expect(summary).toMatchObject({
      delivered: 0,
      failed: 1,
      email: { sent: 1, failed: 0, deferred: 0 },
    });
    expect(client.rpc).toHaveBeenLastCalledWith(
      "complete_operational_alert_notification",
      expect.objectContaining({ p_success: false }),
    );
  });

  it.each([
    ["l'ouverture d'un avertissement", { severity: "warning", event_type: "opened" }],
    ["un avertissement aggravé", { severity: "warning", event_type: "escalated" }],
    ["la fermeture d'un avertissement", { severity: "warning", event_type: "resolved" }],
    ["la fermeture d'une alerte critique", { severity: "critical", event_type: "resolved" }],
  ] as const)(
    "laisse %s au résumé du matin, sans rien changer au canal principal",
    async (_, over) => {
      const client = rpcClient([{ ...alert, ...over }]);
      const fetchImpl = routedFetch({});
      const summary = await deliverOperationalAlertNotifications({
        client,
        env: { ...github, ...resend, OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" },
        fetchImpl,
      });

      expect(callsTo(fetchImpl, "api.resend.com")).toHaveLength(0);
      expect(callsTo(fetchImpl, "api.github.com")).toHaveLength(1);
      expect(summary).toMatchObject({ delivered: 1, email: { sent: 0, failed: 0, deferred: 1 } });
    },
  );

  it("sans canal principal, une alerte laissée au résumé est tenue pour remise", async () => {
    const client = rpcClient([{ ...alert, severity: "warning" }]);
    const summary = await deliverOperationalAlertNotifications({
      client,
      env: { ...resend, OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" },
      fetchImpl: routedFetch({}),
    });
    expect(summary).toMatchObject({ channel: "email", delivered: 1, failed: 0 });
  });

  it.each([
    ["un avertissement devenu critique part tout de suite", new Set<string>(), 1],
    ["le rappel de 24 heures d'une critique attend le résumé", new Set(["cron.stale"]), 0],
  ])("%s", async (_, reminders, emails) => {
    const fetchImpl = routedFetch({});
    const readReminders = vi.fn(async () => reminders);
    await deliverOperationalAlertNotifications({
      client: rpcClient([{ ...alert, event_type: "updated" }]),
      env: { ...github, ...resend, OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" },
      fetchImpl,
      readReminders,
    });
    expect(readReminders).toHaveBeenCalledWith(["cron.stale"]);
    expect(callsTo(fetchImpl, "api.resend.com")).toHaveLength(emails);
    expect(callsTo(fetchImpl, "api.github.com")).toHaveLength(1);
  });

  it("dans le doute (lecture impossible), envoie tout de suite", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchImpl = routedFetch({});
    await deliverOperationalAlertNotifications({
      client: rpcClient([{ ...alert, event_type: "updated" }]),
      env: { ...github, ...resend, OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" },
      fetchImpl,
      readReminders: async () => {
        throw new Error("colonne absente");
      },
    });
    expect(callsTo(fetchImpl, "api.resend.com")).toHaveLength(1);
  });

  it("works alone when there is no GitHub token", async () => {
    const client = rpcClient();
    const fetchImpl = routedFetch({});

    const summary = await deliverOperationalAlertNotifications({
      client,
      env: { ...resend, OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" },
      fetchImpl,
    });

    expect(summary).toMatchObject({ channel: "email", configured: true, delivered: 1, failed: 0 });
    expect(callsTo(fetchImpl, "api.github.com")).toHaveLength(0);
  });

  it("retries an email-only incident when the email fails", async () => {
    const client = rpcClient();
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const summary = await deliverOperationalAlertNotifications({
      client,
      env: { ...resend, OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" },
      fetchImpl: routedFetch({
        resend: Response.json({ message: "Invalid to: owner@example.test" }, { status: 422 }),
      }),
    });

    expect(summary).toMatchObject({ delivered: 0, failed: 1 });
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("resend_422");
    expect(logged).not.toMatch(/@|Invalid to/);
    expect(client.rpc).toHaveBeenLastCalledWith(
      "complete_operational_alert_notification",
      expect.objectContaining({
        p_success: false,
        p_error_message: "Invalid to: owner@example.test",
      }),
    );
  });

  it("stays off, without claiming anything, when the address is there but Resend is not", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const client = rpcClient();

    expect(
      resolveOperationalAlertEmailConfig({ OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" }),
    ).toBeNull();
    await expect(
      deliverOperationalAlertNotifications({
        client,
        env: { OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" },
      }),
    ).resolves.toMatchObject({ configured: false, claimed: 0 });
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it("keeps only valid addresses, three at most", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(
      resolveOperationalAlertEmailConfig({
        ...resend,
        OPERATIONS_ALERT_EMAIL_TO:
          "a@example.test, not an address, b@example.test,c@example.test,d@example.test",
      })?.to,
    ).toEqual(["a@example.test", "b@example.test", "c@example.test"]);
    expect(
      resolveOperationalAlertEmailConfig({ ...resend, OPERATIONS_ALERT_EMAIL_TO: "nobody" }),
    ).toBeNull();
  });

  it("escapes the incident details in the HTML body", () => {
    const message = buildOperationalAlertEmail(
      { ...alert, details: { note: "<script>alert(1)</script>" }, resolved_at: null },
      "production",
      { from: "alertes@immojudis.test", to: "owner@example.test" },
    );

    expect(message.html).not.toContain("<script>");
    expect(message.html).toContain("&lt;script&gt;");
    expect(message.subject).toBe(
      "[Immojudis] Nouvelle alerte critique : Tâches planifiées en retard",
    );
  });

  it("leaves the identifiers key out of the text and the HTML, and keeps the numbers", async () => {
    const fetchImpl = routedFetch({});
    await deliverOperationalAlertNotifications({
      client: rpcClient([
        {
          ...alert,
          alert_key: "billing.reconciliation.mismatch",
          details: {
            discrepancy_count: 7,
            kinds: { stripe_access_database_closed: 7 },
            [OPERATIONAL_ALERT_IDENTIFIERS_KEY]: [
              {
                kind: "stripe_access_database_closed",
                subscription: "sub_secret_1",
                user: "user-9",
              },
            ],
          },
        },
      ]),
      env: { ...resend, OPERATIONS_ALERT_EMAIL_TO: "owner@example.test" },
      fetchImpl,
    });

    const [[, request]] = callsTo(fetchImpl, "api.resend.com");
    const { text, html } = JSON.parse(String(request?.body));
    for (const body of [text, html]) {
      expect(body).not.toContain(OPERATIONAL_ALERT_IDENTIFIERS_KEY);
      expect(body).not.toContain("sub_secret_1");
      expect(body).not.toContain("user-9");
      expect(body).toContain("discrepancy_count");
      expect(body).toContain("stripe_access_database_closed");
    }
    expect(text).toContain('"discrepancy_count": 7');
  });

  it("names an aggravated incident in the subject and the body", () => {
    const message = buildOperationalAlertEmail(
      {
        ...alert,
        event_type: "escalated",
        details: { stale_job_count: 2, stale_jobs: ["sale-change-monitor", "sale-reminders"] },
      },
      "production",
      { from: "alertes@immojudis.test", to: "owner@example.test" },
    );

    expect(message.subject).toBe(
      "[Immojudis] Alerte critique aggravée : Tâches planifiées en retard",
    );
    expect(message.text).toContain("sale-reminders");
  });
});

describe("isDailyReminder", () => {
  const row = {
    notified_severity: "critical",
    notified_at: "2026-07-27T10:20:00Z",
    first_seen_at: "2026-07-01T00:00:00Z",
    reopened_at: "2026-07-27T10:15:00Z",
  };
  it("reconnaît une critique déjà annoncée comme telle depuis son ouverture", () => {
    expect(isDailyReminder(row)).toBe(true);
    expect(isDailyReminder({ ...row, reopened_at: null })).toBe(true);
  });
  it("écarte tout le reste", () => {
    expect(isDailyReminder({ ...row, notified_severity: "warning" })).toBe(false);
    expect(isDailyReminder({ ...row, notified_severity: null })).toBe(false);
    expect(isDailyReminder({ ...row, notified_at: null })).toBe(false);
    // Annoncée critique lors d'un incident précédent seulement.
    expect(isDailyReminder({ ...row, notified_at: "2026-07-27T09:00:00Z" })).toBe(false);
  });
});

describe("operational alert workflow", () => {
  // Le dépôt est public : le résumé du job ne doit jamais recopier `details` (identifiants Stripe, comptes).
  const workflow = readFileSync(
    join(process.cwd(), ".github/workflows/operational-alert.yml"),
    "utf8",
  );
  const steps = workflow.slice(workflow.indexOf("jobs:"));

  it("n'écrit pas le JSON details dans le résumé du job ni dans les journaux", () => {
    expect(steps).not.toMatch(/inputs\.details/);
    expect(steps).not.toMatch(/ALERT_DETAILS/);
    expect(steps).not.toMatch(/Diagnostic/);
  });

  it("n'exige plus details, que l'application n'envoie plus", () => {
    const input = workflow.slice(
      workflow.indexOf("      details:"),
      workflow.indexOf("first_seen_at:"),
    );
    expect(input).toMatch(/required: false/);
    expect(input).not.toMatch(/required: true/);
  });

  it("garde la clé, la gravité, le type d'événement et les dates dans le résumé", () => {
    for (const variable of [
      "ALERT_KEY",
      "ALERT_SEVERITY",
      "ALERT_EVENT",
      "ALERT_FIRST_SEEN_AT",
      "ALERT_LAST_SEEN_AT",
      "ALERT_RESOLVED_AT",
    ]) {
      expect(steps).toContain(`"$${variable}"`);
    }
  });

  // Une étape par événement : son `if:` et son `run:`.
  const step = (name: string) => {
    const start = steps.indexOf(`- name: ${name}`);
    const next = steps.indexOf("- name:", start + 1);
    return steps.slice(start, next < 0 ? undefined : next);
  };

  it("échoue sur un incident aggravé comme sur une ouverture", () => {
    const failing = step("Raise external incident signal");
    expect(failing).toContain("inputs.event_type == 'opened'");
    expect(failing).toContain("inputs.event_type == 'escalated'");
    expect(failing).toMatch(/exit 1/);
  });

  it("garde le rappel quotidien en simple avertissement", () => {
    const reminder = step("Daily reminder for an incident that is still open");
    expect(reminder).toContain("if: inputs.event_type == 'updated'");
    expect(reminder).toContain("::warning");
    expect(reminder).not.toMatch(/exit 1|escalated/);
  });
});
