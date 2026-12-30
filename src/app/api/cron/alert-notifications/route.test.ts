import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigurationError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  confirmations: vi.fn(),
  assertComplete: vi.fn(),
  runMonitoredCron: vi.fn(),
  syncAlert: vi.fn(),
}));

vi.mock("@/lib/deferred-email-alert", () => ({ syncDeferredEmailAlert: mocks.syncAlert }));
vi.mock("@/lib/cron-jobs", () => ({
  runMonitoredCron: mocks.runMonitoredCron,
}));
vi.mock("@/lib/alert-notifications", () => ({
  dispatchDueAlertNotifications: mocks.dispatch,
  assertAlertNotificationDispatchComplete: mocks.assertComplete,
}));
vi.mock("@/lib/commercial-acceptance", () => ({
  retryFailedCommercialConfirmations: mocks.confirmations,
}));

import { GET, maxDuration } from "./route";

describe("alert notifications cron route", () => {
  afterEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
  });

  function runHandler() {
    mocks.runMonitoredCron.mockImplementationOnce(
      async (
        _request: Request,
        _jobName: string,
        handler: () => Promise<Record<string, unknown>>,
      ) => Response.json(await handler()),
    );
    return GET(new Request("https://example.test/api/cron/alert-notifications"));
  }

  it("passe par la supervision, sous son nom, avec un rattrapage une heure après l'évaluation", async () => {
    mocks.dispatch.mockResolvedValueOnce({ emailCandidateCount: 0 });
    mocks.confirmations.mockResolvedValueOnce({ sentCount: 0 });
    await runHandler();
    const [, jobName, , options] = mocks.runMonitoredCron.mock.calls[0];
    expect(jobName).toBe("alert-notifications");
    // `smart-alerts` : 08:15 ; l'envoi : 09:30 (voir vercel.json).
    expect(options).toBeUndefined();
  });

  it("déclare une durée maximale", () => {
    expect(maxDuration).toBe(300);
  });

  it("vérifie les envois d'e-mails après avoir tout envoyé, puis rend le rapport", async () => {
    const alerts = { emailCandidateCount: 3, emailFailedCount: 0 };
    mocks.dispatch.mockResolvedValueOnce(alerts);
    mocks.confirmations.mockResolvedValueOnce({ sentCount: 1 });
    const response = await runHandler();
    expect(mocks.assertComplete).toHaveBeenCalledWith(alerts);
    expect(await response.json()).toMatchObject({
      emailCandidateCount: 3,
      commercialConfirmations: { sentCount: 1 },
    });
  });

  it("borne l'envoi sous la durée de la route, reprises du passage comprises", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    mocks.dispatch.mockResolvedValueOnce({});
    mocks.confirmations.mockResolvedValueOnce({});
    await runHandler();
    const { deadline } = mocks.dispatch.mock.calls[0][0];
    expect(deadline).toBeGreaterThan(1_000_000);
    expect(deadline).toBeLessThanOrEqual(1_000_000 + (maxDuration - 45) * 1_000);
    vi.restoreAllMocks();
  });

  it.each([
    ["des comptes reportés ouvrent l'alerte", 7, 0, [["alert-notifications", 7]]],
    ["une file vidée la referme", 0, 0, [["alert-notifications", 0]]],
    ["une file en échec ne la referme pas", 0, 3, []],
  ])("alerte des emails reportés : %s", async (_label, deferred, left, calls) => {
    mocks.dispatch.mockResolvedValueOnce({
      emailDeferredAccountCount: deferred,
      emailLeftInQueueCount: left,
      notifications: [{ alertName: "Maison de Claire" }],
    });
    mocks.confirmations.mockResolvedValueOnce({});
    const report = await (await runHandler()).text();
    expect(mocks.syncAlert.mock.calls).toEqual(calls);
    // Le rapport du passage est journalisé : jamais le contenu des notifications.
    expect(report).not.toContain("Claire");
  });

  it.each([
    [
      "des confirmations reportées ouvrent leur alerte",
      2,
      false,
      [["commercial-confirmations", 2]],
    ],
    ["la dernière confirmation partie la referme", 0, true, [["commercial-confirmations", 0]]],
    ["une confirmation toujours pas envoyée ne la referme pas", 0, false, []],
  ])("alerte des emails reportés : %s", async (_label, deferredCount, allSent, calls) => {
    mocks.dispatch.mockResolvedValueOnce({
      emailDeferredAccountCount: 0,
      emailLeftInQueueCount: 1,
    });
    mocks.confirmations.mockResolvedValueOnce({ deferredCount, allSent });
    await runHandler();
    expect(mocks.syncAlert.mock.calls).toEqual(calls);
  });

  it("fait échouer le passage quand la vérification refuse (e-mails non partis)", async () => {
    mocks.dispatch.mockResolvedValueOnce({ emailCandidateCount: 3 });
    mocks.confirmations.mockResolvedValueOnce({});
    mocks.assertComplete.mockImplementationOnce(() => {
      throw new ConfigurationError(
        "Alertes e-mail : 3 envoi(s) dû(s) mais l'envoi d'e-mails n'est pas configuré.",
      );
    });
    await expect(runHandler()).rejects.toThrow("n'est pas configuré");
    // Les confirmations commerciales ont été tentées avant : rien n'est perdu par l'échec.
    expect(mocks.confirmations).toHaveBeenCalledTimes(1);
  });
});
