import { describe, expect, it } from "vitest";
import { computeWithdrawalRefundCents } from "./contract-withdrawal";

const periodStart = new Date("2026-10-01T00:00:00.000Z");
const periodEnd = new Date("2026-10-31T00:00:00.000Z"); // 30 days

describe("computeWithdrawalRefundCents", () => {
  const base = { chargedCents: 2_900, periodStart, periodEnd };

  it("refunds everything in full mode", () => {
    expect(
      computeWithdrawalRefundCents({
        ...base,
        submittedAt: new Date("2026-10-20T00:00:00.000Z"),
        mode: "full",
      }),
    ).toBe(2_900);
  });

  it("keeps the part of the period already provided in prorata mode", () => {
    // 3 days started out of 30: 90 % of 29 EUR comes back.
    expect(
      computeWithdrawalRefundCents({
        ...base,
        submittedAt: new Date("2026-10-03T06:00:00.000Z"),
        mode: "prorata",
      }),
    ).toBe(Math.floor(2_900 * (27 / 30)));
  });

  it("counts a started day as provided", () => {
    const sameInstant = computeWithdrawalRefundCents({
      ...base,
      submittedAt: periodStart,
      mode: "prorata",
    });
    expect(sameInstant).toBeLessThanOrEqual(2_900);
    expect(sameInstant).toBe(Math.floor(2_900 * (30 / 30)));
    const nextHour = computeWithdrawalRefundCents({
      ...base,
      submittedAt: new Date("2026-10-01T01:00:00.000Z"),
      mode: "prorata",
    });
    expect(nextHour).toBe(Math.floor(2_900 * (29 / 30)));
  });

  it("refunds nothing once the period is over", () => {
    expect(
      computeWithdrawalRefundCents({
        ...base,
        submittedAt: new Date("2026-11-05T00:00:00.000Z"),
        mode: "prorata",
      }),
    ).toBe(0);
  });

  it("never refunds more than what is left of the charge", () => {
    expect(
      computeWithdrawalRefundCents({
        ...base,
        alreadyRefundedCents: 2_500,
        submittedAt: new Date("2026-10-02T00:00:00.000Z"),
        mode: "full",
      }),
    ).toBe(400);
    expect(
      computeWithdrawalRefundCents({
        ...base,
        alreadyRefundedCents: 2_900,
        submittedAt: new Date("2026-10-02T00:00:00.000Z"),
        mode: "full",
      }),
    ).toBe(0);
  });

  it("counts what was already refunded toward the prorata (C9: no second prorata on a retry)", () => {
    const submittedAt = new Date("2026-10-04T00:00:00.000Z"); // 3 days provided, 27 left
    const first = computeWithdrawalRefundCents({ ...base, submittedAt, mode: "prorata" });
    expect(first).toBe(2_610);
    // Same request run again (same day or later): nothing more is due.
    expect(
      computeWithdrawalRefundCents({
        ...base,
        alreadyRefundedCents: first,
        submittedAt,
        mode: "prorata",
      }),
    ).toBe(0);
    expect(
      computeWithdrawalRefundCents({
        ...base,
        alreadyRefundedCents: first,
        submittedAt: new Date("2026-10-06T00:00:00.000Z"),
        mode: "prorata",
      }),
    ).toBe(0);
    // An earlier partial refund is topped up to the prorata, not added to it.
    expect(
      computeWithdrawalRefundCents({
        ...base,
        alreadyRefundedCents: 1_000,
        submittedAt,
        mode: "prorata",
      }),
    ).toBe(1_610);
  });

  it("refunds nothing when no charge was made (trial) or the period is invalid", () => {
    expect(
      computeWithdrawalRefundCents({
        chargedCents: 0,
        periodStart,
        periodEnd,
        submittedAt: periodStart,
        mode: "full",
      }),
    ).toBe(0);
    expect(
      computeWithdrawalRefundCents({
        ...base,
        periodEnd: periodStart,
        submittedAt: periodStart,
        mode: "prorata",
      }),
    ).toBe(0);
  });
});
