import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), settings: vi.fn(), warning: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));
vi.mock("@/lib/information-agent/autopilot-settings", () => ({
  loadAutopilotSettings: mocks.settings,
  syncAutopilotWarning: mocks.warning,
}));

import {
  evaluateAutopilotTechnicalPause,
  reviewAutopilotTechnicalPause,
} from "./autopilot-technical-pause";

beforeEach(() => vi.resetAllMocks());

describe("pause technique", () => {
  it("rend la décision de la base ; une panne ou une réponse inconnue n'est jamais une reprise", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: "resumed", error: null });
    expect(await reviewAutopilotTechnicalPause()).toBe("resumed");
    mocks.rpc.mockResolvedValueOnce({ data: null, error: new Error("base indisponible") });
    await expect(reviewAutopilotTechnicalPause()).rejects.toThrow("base indisponible");
    mocks.rpc.mockResolvedValueOnce({ data: "autre", error: null });
    await expect(reviewAutopilotTechnicalPause()).rejects.toThrow();
  });

  it("avertissement ouvert avec la cause et la date, puis refermé", async () => {
    mocks.settings.mockResolvedValueOnce({
      technicalPauseReason: "api_errors",
      pausedUntil: "2026-11-09T08:30:00Z",
    });
    await evaluateAutopilotTechnicalPause();
    expect(mocks.warning).toHaveBeenLastCalledWith(
      "technical_pause",
      true,
      expect.objectContaining({
        cause: "trois erreurs consécutives du fournisseur d’envoi",
        resume_at: "2026-11-09T08:30:00Z",
      }),
    );
    mocks.settings.mockResolvedValueOnce({ technicalPauseReason: null, pausedUntil: null });
    await evaluateAutopilotTechnicalPause();
    expect(mocks.warning).toHaveBeenLastCalledWith("technical_pause", false, undefined);
  });
});
