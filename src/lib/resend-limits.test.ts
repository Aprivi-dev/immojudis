import { describe, expect, it } from "vitest";
import {
  DAILY_SENDS_BEFORE_RESERVE,
  openSendGate,
  resendLimit,
  ResendRejectedError,
} from "@/lib/resend-limits";

describe("limites du prestataire d'envoi", () => {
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
