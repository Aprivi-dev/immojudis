import { describe, expect, it } from "vitest";
import type { SaleTimelineEvent } from "./sale-passages";
import {
  audienceOutlookTeaser,
  buildOutlookSignals,
  feesPendingNote,
  feesRules,
  feesUnread,
  observedFeesRange,
  outlookRules,
  parsePublishedFees,
} from "./audience-outlook";

const event = (kind: string, observedAt: string) => ({
  kind: kind as SaleTimelineEvent["kind"],
  previous: null,
  value: null,
  observedAt,
  backfilled: false,
});

function passages(kinds: [string, string][], previousPassageCount = 0) {
  const timeline = kinds.map(([kind, at]) => event(kind, at));
  return {
    access: "full" as const,
    timeline,
    previousPassages: [],
    summary: {
      previousPassageCount,
      priceChangePct: null,
      postponementCount: timeline.filter((item) => item.kind === "postponed").length,
    },
  };
}

describe("parsePublishedFees", () => {
  it("reads the amount a source publishes, rounded to the euro", () => {
    expect(parsePublishedFees("11 457,74 €")).toBe(11458);
    expect(parsePublishedFees("11 457,74 €")).toBe(11458);
    expect(parsePublishedFees("5 263 euros")).toBe(5263);
    expect(parsePublishedFees("1.234,50 €")).toBe(1235);
    expect(parsePublishedFees("Frais préalables : 3945.21 EUR")).toBe(3945);
  });

  it("reads nothing from a sentence, two amounts or an implausible amount", () => {
    expect(parsePublishedFees("Ces frais seront connus une semaine avant la vente")).toBeNull();
    expect(parsePublishedFees("5 000 € ou 6 000 €")).toBeNull();
    expect(parsePublishedFees("100 €")).toBeNull();
    expect(parsePublishedFees("250 000 €")).toBeNull();
    expect(parsePublishedFees(null)).toBeNull();
  });
});

describe("feesPendingNote", () => {
  it("keeps the sentence of the listing only when it carries no figure", () => {
    expect(feesPendingNote("Ces frais seront connus une semaine avant la vente")).toBe(
      "Ces frais seront connus une semaine avant la vente",
    );
    expect(feesPendingNote("11 457,74 €")).toBeNull();
    expect(feesPendingNote("Appelez le 01 02 03 04 05")).toBeNull();
  });
});

describe("feesUnread", () => {
  it("is true only for a text with a figure that could not be read as one amount", () => {
    expect(feesUnread("8 405,32 € TTC dont TVA 1 400,89 €")).toBe(true);
    expect(feesUnread("11 457,74 €")).toBe(false);
    expect(feesUnread("Ces frais seront connus une semaine avant la vente")).toBe(false);
    expect(feesUnread(null)).toBe(false);
  });
});

describe("observedFeesRange", () => {
  const sample = (amount: number, tribunalCode: string | null = null) => ({ amount, tribunalCode });

  it("gives no range below the minimum sample", () => {
    expect(
      observedFeesRange(
        [4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000].map((a) => sample(a)),
        null,
      ),
    ).toBeNull();
  });

  it("gives the national quartiles from ten sales", () => {
    const amounts = [4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000, 13000];
    expect(
      observedFeesRange(
        amounts.map((a) => sample(a, "TJ1")),
        "TJ9",
      ),
    ).toEqual({
      count: 10,
      low: 6250,
      median: 8500,
      high: 10750,
      min: 4000,
      max: 13000,
      scope: "national",
    });
  });

  it("prefers the sales of the same court once there are five", () => {
    const samples = [
      ...[5000, 5200, 5400, 5600, 5800].map((a) => sample(a, "TJ1")),
      ...[9000, 9500].map((a) => sample(a, "TJ2")),
    ];
    expect(observedFeesRange(samples, "TJ1")).toMatchObject({
      count: 5,
      scope: "tribunal",
      median: 5400,
    });
    expect(observedFeesRange(samples, "TJ2")).toBeNull();
  });
});

describe("buildOutlookSignals", () => {
  it("finds nothing on a listing that never moved", () => {
    expect(
      buildOutlookSignals({
        status: "upcoming",
        passages: passages([["first_seen", "2026-10-01T10:00:00Z"]]),
        presence: [
          { sourceLabel: "Licitor", state: "present", availability: "available", checkedAt: null },
        ],
      }),
    ).toEqual([]);
  });

  it("counts the hearing changes and dates the last one", () => {
    const [signal] = buildOutlookSignals({
      status: "upcoming",
      passages: passages([
        ["first_seen", "2026-09-01T10:00:00Z"],
        ["sale_date_changed", "2026-10-02T10:00:00Z"],
        ["sale_date_changed", "2026-11-12T10:00:00Z"],
      ]),
      presence: [],
    });
    expect(signal.kind).toBe("date_moved");
    expect(signal.title).toContain("2 fois");
    expect(signal.detail).toContain("12 novembre 2026");
  });

  it("reports a listing gone from a source that was read in full, and what remains online", () => {
    const [signal] = buildOutlookSignals({
      status: "upcoming",
      passages: passages([]),
      presence: [
        {
          sourceLabel: "Avoventes",
          state: "absent",
          availability: "available",
          checkedAt: "2026-12-04T08:42:00Z",
        },
        { sourceLabel: "Licitor", state: "present", availability: "available", checkedAt: null },
      ],
    });
    expect(signal.kind).toBe("source_absent");
    expect(signal.title).toBe("Annonce retirée de Avoventes");
    expect(signal.detail).toContain("au 4 décembre 2026");
    expect(signal.detail).toContain("une autre source");
  });

  it("does not call a listing gone when the source was only partly read", () => {
    expect(
      buildOutlookSignals({
        status: "upcoming",
        passages: passages([]),
        presence: [
          { sourceLabel: "X", state: "absent", availability: "partial", checkedAt: null },
          { sourceLabel: "Y", state: "absent", availability: "access_denied", checkedAt: null },
        ],
      }),
    ).toEqual([]);
  });

  it("never names an internal source", () => {
    const [signal] = buildOutlookSignals({
      status: "upcoming",
      passages: passages([]),
      presence: [
        { sourceLabel: null, state: "absent", availability: "available", checkedAt: null },
      ],
    });
    expect(signal.title).toBe("Annonce retirée d’un site qui la publiait");
  });

  it("orders cancelled, postponed, moved, gone, earlier passages", () => {
    const signals = buildOutlookSignals({
      status: "postponed",
      passages: passages(
        [
          ["sale_date_changed", "2026-10-02T10:00:00Z"],
          ["postponed", "2026-11-02T10:00:00Z"],
          ["cancelled", "2026-11-20T10:00:00Z"],
        ],
        2,
      ),
      presence: [
        { sourceLabel: "Licitor", state: "absent", availability: "available", checkedAt: null },
      ],
    });
    expect(signals.map((signal) => signal.kind)).toEqual([
      "cancelled",
      "postponed",
      "date_moved",
      "source_absent",
      "previous_passages",
    ]);
  });

  it("never gives a probability, a debt or a name", () => {
    const text = JSON.stringify([
      buildOutlookSignals({
        status: "postponed",
        passages: passages([["postponed", "2026-11-02T10:00:00Z"]], 1),
        presence: [],
      }),
      outlookRules("judicial_seizure"),
      outlookRules("judicial_partition"),
      outlookRules("insolvency"),
      outlookRules(null),
    ]);
    expect(text).not.toMatch(/%|probabilit|chance|dette de|créance de/i);
  });
});

describe("rules by legal framework", () => {
  it("keeps the postponement rules of the seizure out of the other frameworks", () => {
    expect(JSON.stringify(outlookRules("judicial_seizure"))).toContain("force majeure");
    for (const framework of ["judicial_partition", "insolvency", "unknown"] as const)
      expect(JSON.stringify(outlookRules(framework))).not.toContain("force majeure");
  });

  it("cites R. 322-58 for the payment of the costs only in a seizure", () => {
    expect(JSON.stringify(feesRules("judicial_seizure"))).toContain("R. 322-58");
    expect(JSON.stringify(feesRules("judicial_partition"))).not.toContain("R. 322-58");
    expect(JSON.stringify(feesRules("judicial_partition"))).toContain("R. 322-42");
  });
});

describe("audienceOutlookTeaser", () => {
  it("keeps the count and a yes or no, never the detail", () => {
    const teaser = audienceOutlookTeaser({
      access: "full",
      firstSeenAt: "2026-10-01T10:00:00Z",
      signals: [{ kind: "date_moved", title: "Date d’audience modifiée une fois", detail: "…" }],
      sourcesOnline: 1,
      fees: { published: 8405, pendingNote: null, unread: false, observed: null },
    });
    expect(teaser).toEqual({ access: "teaser", signalCount: 1, feesPublished: true });
  });
});
