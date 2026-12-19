import { describe, expect, it } from "vitest";
import {
  stripeDisputeIsCleared,
  stripeDisputeStatusToPaymentState,
  stripeDisputeStatusToPlanStatus,
} from "@/lib/billing-revocation";

describe("statut d'un litige Stripe", () => {
  it("pauses disputed access and restores only a still-valid won dispute", () => {
    const now = new Date("2026-07-14T12:00:00.000Z");
    expect(stripeDisputeStatusToPlanStatus("under_review", "2026-08-01T00:00:00.000Z", now)).toBe(
      "paused",
    );
    expect(stripeDisputeStatusToPlanStatus("lost", "2026-08-01T00:00:00.000Z", now)).toBe(
      "cancelled",
    );
    expect(stripeDisputeStatusToPlanStatus("won", "2026-08-01T00:00:00.000Z", now)).toBe("active");
    expect(stripeDisputeStatusToPlanStatus("won", "2026-07-01T00:00:00.000Z", now)).toBe("expired");
    // n° 46 : un litige qui n'a jamais abouti rend l'accès, il ne reste pas suspendu à vie.
    for (const cleared of ["warning_closed", "prevented"]) {
      expect(stripeDisputeIsCleared(cleared)).toBe(true);
      expect(stripeDisputeStatusToPlanStatus(cleared, "2026-08-01T00:00:00.000Z", now)).toBe(
        "active",
      );
      expect(stripeDisputeStatusToPaymentState(cleared)).toBe("cleared");
    }
    for (const open of [
      "needs_response",
      "under_review",
      "warning_needs_response",
      "warning_under_review",
    ]) {
      expect(stripeDisputeIsCleared(open)).toBe(false);
      expect(stripeDisputeStatusToPaymentState(open)).toBe("disputed");
    }
    expect(stripeDisputeStatusToPaymentState("under_review")).toBe("disputed");
    expect(stripeDisputeStatusToPaymentState("lost")).toBe("dispute_lost");
    expect(stripeDisputeStatusToPaymentState("won")).toBe("cleared");
  });
});
