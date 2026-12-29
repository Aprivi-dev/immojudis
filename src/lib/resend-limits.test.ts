import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { errorCode } from "@/lib/log-error-code";
import {
  DAILY_SENDS_BEFORE_RESERVE,
  openSendGate,
  resendLimit,
  ResendRejectedError,
} from "@/lib/resend-limits";

describe("limites du prestataire d'envoi", () => {
  it("ne donne le motif du prestataire qu'à qui le demande, jamais à un journal", () => {
    const refusal = new ResendRejectedError(422, "Invalid to: client@example.test");
    expect(refusal.providerDetail).toBe("Invalid to: client@example.test");
    expect(errorCode(refusal)).toBe("resend_422");
    for (const logged of [refusal.message, inspect(refusal), JSON.stringify(refusal)]) {
      expect(logged).toContain("422");
      expect(logged).not.toMatch(/client@|Invalid to/);
    }
    expect(new ResendRejectedError(500).providerDetail).toBe("Resend a refusé l'envoi (500).");
  });

  it("ajoute au code le nom de l'erreur, s'il est un mot simple et court", () => {
    const codeOf = (name: string) => errorCode(new ResendRejectedError(429, "x", name));
    expect(codeOf("daily_quota_exceeded")).toBe("resend_429_daily_quota_exceeded");
    for (const name of ["client@example.test", "Jean Exemple", "", "a".repeat(30)]) {
      expect(codeOf(name)).toBe("resend_429");
    }
  });

  it("ne prend pour une limite qu'un refus du prestataire en 429", () => {
    expect(resendLimit(new ResendRejectedError(429, "x", "daily_quota_exceeded"))).toBe("quota");
    expect(resendLimit(new ResendRejectedError(429))).toBe("rate");
    expect(resendLimit(new ResendRejectedError(403, "x", "daily_quota_exceeded"))).toBeNull();
    expect(resendLimit(new Error("daily_quota_exceeded"))).toBeNull();
  });

  it("une limite de quota arrête le passage, des envois trop rapprochés non", () => {
    const gate = openSendGate({ reserve: false });
    gate.refused(new ResendRejectedError(429));
    gate.refused(new ResendRejectedError(422));
    expect(gate.closed).toBe(false);
    gate.refused(new ResendRejectedError(429, "x", "monthly_quota_exceeded"));
    expect(gate.closed).toBe(true);
  });

  it("la réserve n'arrête que les emails qui peuvent attendre, et seulement si le compte est connu", () => {
    const optional = openSendGate({ reserve: true });
    optional.accepted({ id: "a" });
    optional.accepted({ id: "a", dailySendCount: null });
    optional.accepted({ id: "a", dailySendCount: DAILY_SENDS_BEFORE_RESERVE - 1 });
    expect(optional.closed).toBe(false);
    optional.accepted({ id: "a", dailySendCount: DAILY_SENDS_BEFORE_RESERVE });
    expect(optional.closed).toBe(true);

    const essential = openSendGate({ reserve: false });
    essential.accepted({ id: "a", dailySendCount: 99 });
    expect(essential.closed).toBe(false);
  });
});
