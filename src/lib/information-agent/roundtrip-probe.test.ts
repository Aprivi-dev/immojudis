import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), send: vi.fn(), probes: [] as string[] }));
vi.mock("@/integrations/supabase/client.server", () => {
  /** Dates d'envoi des sondes échues ; seul le filtre des 7 jours est rejoué. */
  const query = {
    since: "",
    select: () => query,
    lt: () => query,
    gt: (_column: string, since: string) => ((query.since = since), query),
    order: () => query,
    limit: async () => ({
      data: mocks.probes.filter((at) => at > query.since).map((sent_at) => ({ sent_at })),
      error: null,
    }),
  };
  return { supabaseAdmin: { rpc: mocks.rpc, from: () => query } };
});
vi.mock("@/lib/send-tracked-email", () => ({ sendTrackedEmail: mocks.send }));

import type { AutopilotSettings } from "./autopilot-rules";
import { loadRoundtripProbeOutlook, sendRoundtripProbe } from "./roundtrip-probe";
import {
  findRoundtripProbe,
  isRoundtripProbeAddress,
  roundtripProbeAddress,
} from "./roundtrip-probe-token";

const DOMAIN = "reponses.immojudis.test";
const SECRET = "s".repeat(40);
const NOW = new Date("2026-12-22T10:00:00.000Z");
const EXPIRES = new Date("2026-12-22T12:00:00.000Z");
const ENV = {
  INFORMATION_AGENT_OUTBOUND_ENABLED: "true",
  INFORMATION_AGENT_OUTBOUND_CANARY_ONLY: "false",
  RESEND_API_KEY: "fixture-key",
  INFORMATION_AGENT_EMAIL_FROM: `Immojudis <enquete@${DOMAIN}>`,
  INFORMATION_AGENT_INBOUND_DOMAIN: DOMAIN,
  INFORMATION_AGENT_PORTAL_SECRET: SECRET,
};
const send = (env: Record<string, string | undefined> = ENV) =>
  sendRoundtripProbe({ env, now: NOW, fetchImpl: vi.fn() as unknown as typeof fetch });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockResolvedValue({
    data: [{ probe_id: 7, expires_at: EXPIRES.toISOString() }],
    error: null,
  });
});

describe("adresse signée d'une sonde", () => {
  const address = roundtripProbeAddress({ probeId: 7, expiresAt: EXPIRES }, DOMAIN, SECRET);

  it("se relit telle quelle, dans la limite de 64 caractères de la partie locale", () => {
    expect(address.split("@")[0].length).toBeLessThanOrEqual(64);
    expect(findRoundtripProbe(["autre@example.test", address], DOMAIN, SECRET)).toEqual({
      probeId: 7,
      expiresAt: EXPIRES,
    });
  });

  it("refuse un autre secret, un autre domaine, un numéro ou une échéance changés", () => {
    expect(findRoundtripProbe([address], DOMAIN, "x".repeat(40))).toBeNull();
    expect(findRoundtripProbe([address], "example.test", SECRET)).toBeNull();
    const seconds = (EXPIRES.getTime() / 1000).toString(36);
    const later = (EXPIRES.getTime() / 1000 + 86_400).toString(36);
    for (const forged of [
      address.replace("sonde-7.", "sonde-8."),
      address.replace(seconds, later),
    ]) {
      expect(forged).not.toBe(address);
      expect(isRoundtripProbeAddress(forged)).toBe(true);
      expect(findRoundtripProbe([forged], DOMAIN, SECRET)).toBeNull();
    }
  });

  it("ne prend pas une adresse de dossier pour une sonde", () => {
    const caseAddress = `enquete+77777777-7777-4777-8777-777777777777@${DOMAIN}`;
    expect(isRoundtripProbeAddress(caseAddress)).toBe(false);
    expect(findRoundtripProbe([caseAddress], DOMAIN, SECRET)).toBeNull();
  });
});

describe("envoi de la sonde", () => {
  it("part de l'expéditeur des demandes vers l'adresse signée, en mode interne", async () => {
    expect(await send()).toBe("sent");
    expect(mocks.rpc).toHaveBeenCalledWith("claim_information_agent_roundtrip_probe", {
      p_now: NOW.toISOString(),
    });
    const [sent] = mocks.send.mock.calls[0];
    expect(sent).toMatchObject({
      apiKey: "fixture-key",
      mode: "internal",
      idempotencyKey: "information-agent-roundtrip-probe-7",
      message: { from: ENV.INFORMATION_AGENT_EMAIL_FROM },
    });
    expect(findRoundtripProbe([sent.message.to], DOMAIN, SECRET)?.probeId).toBe(7);
  });

  it("déjà partie dans les 24 heures : rien n'est envoyé", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    expect(await send()).toBe("already_claimed");
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("envoi fermé ou canari : ni envoi, ni réservation", async () => {
    expect(await send({ ...ENV, INFORMATION_AGENT_OUTBOUND_ENABLED: "false" })).toBe(
      "outbound_closed",
    );
    expect(await send({ ...ENV, INFORMATION_AGENT_OUTBOUND_CANARY_ONLY: undefined })).toBe(
      "outbound_closed",
    );
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("secret absent : la sonde du jour n'est pas consommée", async () => {
    await expect(send({ ...ENV, INFORMATION_AGENT_PORTAL_SECRET: undefined })).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("envoi refusé par le fournisseur : la raison est inscrite, l'erreur remonte", async () => {
    mocks.send.mockRejectedValue(new Error("Resend 500"));
    await expect(send()).rejects.toThrow("Resend 500");
    expect(mocks.rpc).toHaveBeenLastCalledWith("refuse_information_agent_roundtrip_probe", {
      p_probe_id: 7,
      p_refusal_code: "send_failed",
    });
  });

  it("raison impossible à inscrire : journalisée, l'erreur d'envoi reste celle qui remonte", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.send.mockRejectedValue(new Error("Resend 500"));
    mocks.rpc
      .mockResolvedValueOnce({
        data: [{ probe_id: 7, expires_at: EXPIRES.toISOString() }],
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: { code: "57014" } });
    await expect(send()).rejects.toThrow("Resend 500");
    expect(logged.mock.calls.flat().join()).toContain("roundtrip_probe_refusal_error");
  });
});

describe("ce que l'écran annonce de la sonde", () => {
  const outlook = ({
    settings = {},
    provenAt = null,
    env = ENV,
  }: {
    settings?: Partial<AutopilotSettings>;
    provenAt?: string | null;
    env?: Record<string, string | undefined>;
  } = {}) =>
    loadRoundtripProbeOutlook({
      settings: {
        mode: "live",
        autoStoppedAt: null,
        pausedUntil: null,
        ...settings,
      } as AutopilotSettings,
      provenAt,
      env,
      now: NOW,
    });

  it("dernière sonde échue sans preuve : échec, jusqu'à une preuve plus récente ou sept jours", async () => {
    mocks.probes = ["2026-12-21T10:00:00.000Z"];
    expect(await outlook()).toBe("failed");
    expect(await outlook({ provenAt: "2026-12-20T10:00:00.000Z" })).toBe("failed");
    expect(await outlook({ provenAt: "2026-12-21T10:05:00.000Z" })).toBe("scheduled");
    mocks.probes = ["2026-12-14T10:00:00.000Z"];
    expect(await outlook()).toBe("scheduled");
  });

  it("pilote éteint, arrêté, en pause ou envoi fermé : aucune sonde promise", async () => {
    mocks.probes = ["2026-12-21T10:00:00.000Z"];
    for (const settings of [
      { mode: "off" as const },
      { autoStoppedAt: "2026-12-21T10:00:00Z" },
      { pausedUntil: "2026-12-23T10:00:00Z" },
    ]) {
      expect(await outlook({ settings })).toBe("not_sending");
    }
    expect(await outlook({ env: { ...ENV, INFORMATION_AGENT_OUTBOUND_ENABLED: "false" } })).toBe(
      "not_sending",
    );
  });
});
