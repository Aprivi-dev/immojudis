import { existsSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const monitored = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/operational-alerts", () => ({ deliverOperationalAlertNotifications: vi.fn() }));
vi.mock("@/lib/monitored-job.server", () => ({
  runMonitoredJob: monitored,
  logCron: vi.fn(),
  DEFAULT_RETRY_DELAYS_MS: [],
}));
import { GET } from "./route";

const call = (authorization?: string) =>
  GET(
    new Request("https://example.test/api/cron/sale-land-reports", {
      headers: authorization ? { authorization } : {},
    }),
  );

describe("déclenchement de la préparation des dossiers du terrain", () => {
  const github = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "secret-de-test");
    vi.stubEnv("GITHUB_SCROLL_TOKEN", "jeton-de-test");
    vi.stubEnv("GITHUB_SCROLL_REPOSITORY", "Owner/repo");
    vi.stubEnv("GITHUB_SCROLL_REF", "main");
    vi.stubGlobal("fetch", github);
    github.mockResolvedValue(new Response(null, { status: 204 }));
    monitored.mockImplementation(async (_name: string, run: () => Promise<object>) => ({
      ok: true,
      runId: "run",
      result: await run(),
    }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it.each([undefined, "Bearer autre"])("refuse %j sans rien déclencher", async (authorization) => {
    expect((await call(authorization)).status).toBe(401);
    expect(github).not.toHaveBeenCalled();
  });

  it("lance le workflow sur main, suivi sous un autre nom que la passe", async () => {
    const response = await call("Bearer secret-de-test");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ dispatched: true, ref: "main" });
    expect(github.mock.calls[0][0]).toBe(
      "https://api.github.com/repos/Owner/repo/actions/workflows/sale-land-reports.yml/dispatches",
    );
    expect(existsSync(".github/workflows/sale-land-reports.yml")).toBe(true);
    expect(monitored.mock.calls[0][0]).toBe("sale-land-reports-dispatch");
  });
});
