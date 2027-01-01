import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ pilot: vi.fn(), thankYous: vi.fn(), searches: vi.fn() }));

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

vi.mock("@/lib/information-agent/autopilot-address-search", () => ({
  runAutopilotAddressSearches: mocks.searches,
}));

import { GET } from "./route";

const run = async () => (await GET(new Request("https://example.test/api/cron"))).json();

describe("GET /api/cron/information-agent-autopilot", () => {
  beforeEach(() => {
    mocks.pilot.mockReset().mockResolvedValue({ outcome: "completed", sent: 2 });
    mocks.thankYous.mockReset().mockResolvedValue(null);
    mocks.searches.mockReset().mockResolvedValue(null);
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

  it("recherche d'adresses : après les envois, avec son propre résumé", async () => {
    mocks.searches.mockResolvedValue({ searched: 2, found: 1 });
    expect(await run()).toEqual({
      outcome: "completed",
      sent: 2,
      addressSearches: { searched: 2, found: 1 },
    });
    const [pilot, thankYous, searches] = [mocks.pilot, mocks.thankYous, mocks.searches].map(
      (mock) => mock.mock.invocationCallOrder[0],
    );
    expect(pilot).toBeLessThan(thankYous);
    expect(thankYous).toBeLessThan(searches);
  });

  it("le pilote lève une erreur : la route échoue et le remerciement n'est pas appelé", async () => {
    mocks.pilot.mockRejectedValue(new Error("panne du pilote"));
    await expect(run()).rejects.toThrow("panne du pilote");
    expect(mocks.thankYous).not.toHaveBeenCalled();
    expect(mocks.searches).not.toHaveBeenCalled();
  });
});
