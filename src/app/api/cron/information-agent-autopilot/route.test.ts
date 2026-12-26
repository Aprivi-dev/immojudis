import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ pilot: vi.fn(), thankYous: vi.fn() }));

vi.mock("@/lib/cron-jobs", () => ({
  runMonitoredCron: async (
    _request: Request,
    _jobName: string,
    handler: () => Promise<Record<string, unknown>>,
  ) => Response.json(await handler()),
}));
vi.mock("@/lib/information-agent-autopilot", () => ({ runInformationAgentAutopilot: mocks.pilot }));
vi.mock("@/lib/information-agent/thank-you", () => ({
  runInformationAgentThankYous: mocks.thankYous,
}));

import { GET } from "./route";

const run = async () => (await GET(new Request("https://example.test/api/cron"))).json();

describe("GET /api/cron/information-agent-autopilot", () => {
  beforeEach(() => {
    mocks.pilot.mockReset().mockResolvedValue({ outcome: "completed", sent: 2 });
    mocks.thankYous.mockReset();
  });

  it("remerciement fermé : le résumé est celui du pilote, inchangé", async () => {
    mocks.thankYous.mockResolvedValue(null);
    expect(await run()).toEqual({ outcome: "completed", sent: 2 });
  });

  it("remerciement en panne : le résumé du pilote reste, avec une marque distincte", async () => {
    const thankYous = { sent: 0, refused: 0, unknown: 0, interrupted: true };
    mocks.thankYous.mockResolvedValue(thankYous);
    expect(await run()).toEqual({ outcome: "completed", sent: 2, thankYous });
  });

  it("le pilote lève une erreur : la route échoue et le remerciement n'est pas appelé", async () => {
    mocks.pilot.mockRejectedValue(new Error("panne du pilote"));
    await expect(run()).rejects.toThrow("panne du pilote");
    expect(mocks.thankYous).not.toHaveBeenCalled();
  });
});
