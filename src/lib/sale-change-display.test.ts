import { describe, expect, it } from "vitest";
import { formatDate } from "@/lib/format/dates";
import type { SaleChangeEventSummary } from "@/lib/sale-change-monitor";
import {
  RECENT_SALE_CHANGE_DAYS,
  describeSaleChange,
  recentSaleChanges,
  saleChangeDetectedOn,
  withdrawnSaleText,
} from "./sale-change-display";

const now = new Date("2026-10-15T10:00:00Z");

function event(overrides: Partial<SaleChangeEventSummary> = {}): SaleChangeEventSummary {
  return {
    id: "event-1",
    saleId: "sale-1",
    watchKind: "favorite",
    watchId: "watch-1",
    eventKind: "price_changed",
    severity: "important",
    fingerprint: "price_changed:startingPriceEur:120000:100000",
    summaryLabel: "Mise à prix abaissée",
    changeSummary: { field: "startingPriceEur", previousValue: 120000, currentValue: 100000 },
    detectedAt: "2026-10-14T06:45:00Z",
    readAt: null,
    dismissedAt: null,
    ...overrides,
  };
}

const normalize = (value: string | null) => value?.replace(/\s/g, " ") ?? null;

describe("describeSaleChange", () => {
  it("says whether the starting price went down, up or just changed", () => {
    expect(describeSaleChange(event())?.label).toBe("Mise à prix abaissée");
    expect(normalize(describeSaleChange(event())!.detail)).toBe("120 000 € → 100 000 €");
    expect(
      describeSaleChange(event({ changeSummary: { previousValue: 100000, currentValue: 120000 } }))
        ?.label,
    ).toBe("Mise à prix augmentée");
    expect(
      describeSaleChange(event({ changeSummary: { previousValue: "x", currentValue: null } })),
    ).toMatchObject({ label: "Mise à prix modifiée", detail: null });
  });

  it("shows the previous and the new date of the sale, in Paris time", () => {
    const change = describeSaleChange(
      event({
        eventKind: "audience_changed",
        changeSummary: {
          field: "saleDate",
          previousValue: "2026-11-12T08:30:00Z",
          currentValue: "2026-12-03T23:30:00Z",
        },
      }),
    );
    expect(change).toMatchObject({
      topic: "date",
      label: "Date de la vente modifiée",
      // 23:30 UTC on 3 December is already 4 December in Paris.
      detail: "12 novembre 2026 → 4 décembre 2026",
    });
  });

  it.each([
    ["postponed", "Vente reportée"],
    ["cancelled", "Vente annulée"],
    ["canceled", "Vente annulée"],
    ["withdrawn", "Vente retirée"],
    ["adjudicated", "Vente adjugée"],
    ["past", "Date de la vente passée"],
    ["autre", "Statut de la vente modifié"],
  ])("labels a status change to %s", (status, label) => {
    expect(
      describeSaleChange(
        event({
          eventKind: "status_changed",
          changeSummary: { field: "status", previousValue: "upcoming", currentValue: status },
        }),
      )?.label,
    ).toBe(label);
  });

  it("gives the known new date of a postponed sale, unless the date is withheld", () => {
    const postponed = event({
      eventKind: "status_changed",
      changeSummary: { field: "status", previousValue: "upcoming", currentValue: "postponed" },
    });
    const day = "12 mars 2027";
    expect(describeSaleChange(postponed, new Set(), day)).toMatchObject({
      label: "Vente reportée",
      detail: "Nouvelle date : 12 mars 2027.",
    });
    expect(describeSaleChange(postponed, new Set(["date"]), day)?.detail).toBe(
      "Nouvelle date à confirmer.",
    );
    const [change] = recentSaleChanges([postponed], new Set(["sale-1"]), {
      now,
      postponedDay: () => day,
    });
    expect(change.detail).toBe("Nouvelle date : 12 mars 2027.");
  });

  it("announces a removal deduced from the source's absence as a missing announcement, not a withdrawal", () => {
    const change = describeSaleChange(
      event({
        eventKind: "status_changed",
        severity: "important",
        changeSummary: {
          field: "status",
          previousValue: "upcoming",
          currentValue: "withdrawn",
          reason: "source_absence",
        },
      }),
    );
    expect(change).toMatchObject({
      topic: "status",
      label: "Annonce disparue de la source",
      detail: "À vérifier auprès de l’organisateur de la vente.",
    });
    expect(`${change?.label} ${change?.detail}`).not.toMatch(/retir/i);
  });

  it("announces an undated sale the collection no longer saw as unseen for 14 days", () => {
    const change = describeSaleChange(
      event({
        eventKind: "status_changed",
        severity: "info",
        changeSummary: {
          field: "status",
          previousValue: "upcoming",
          currentValue: "unknown",
          reason: "unseen_undated",
        },
      }),
    );
    expect(change).toMatchObject({
      topic: "status",
      label: "Annonce non revue depuis 14 jours",
      detail:
        "Elle n’est plus présentée comme à venir. À vérifier auprès de l’organisateur de la vente.",
    });
  });

  it("keeps « Vente retirée » for a withdrawal the source itself published", () => {
    expect(
      describeSaleChange(
        event({
          eventKind: "status_changed",
          changeSummary: { field: "status", previousValue: "upcoming", currentValue: "withdrawn" },
        }),
      )?.label,
    ).toBe("Vente retirée");
  });

  it("only accepts the known document labels, never free text", () => {
    const documents = (summaryLabel: string) =>
      describeSaleChange(event({ eventKind: "documents_changed", summaryLabel }))?.label;
    expect(documents("Nouveau document détecté")).toBe("Nouveau document détecté");
    expect(documents("<script>")).toBe("Documents modifiés");
  });

  it("does not show score changes", () => {
    expect(describeSaleChange(event({ eventKind: "score_changed" }))).toBeNull();
  });

  it("masks the values of a topic held back by the review of the fiche", () => {
    expect(describeSaleChange(event(), new Set(["price"]))?.detail).toBe("Montants à confirmer.");
    expect(
      describeSaleChange(
        event({
          eventKind: "audience_changed",
          changeSummary: {
            previousValue: "2026-11-12T08:30:00Z",
            currentValue: "2026-12-03T08:30:00Z",
          },
        }),
        new Set(["date"]),
      )?.detail,
    ).toBe("Dates à confirmer.");
  });
});

describe("recentSaleChanges", () => {
  const followed = new Set(["sale-1", "sale-2"]);

  it("lists the followed sales only, newest first", () => {
    const list = recentSaleChanges(
      [
        event({ id: "old", detectedAt: "2026-10-01T06:00:00Z" }),
        event({
          id: "other-sale",
          saleId: "sale-9",
          detectedAt: "2026-10-14T06:00:00Z",
        }),
        event({
          id: "new",
          saleId: "sale-2",
          fingerprint: "other",
          detectedAt: "2026-10-14T06:00:00Z",
        }),
      ],
      followed,
      { now },
    );
    expect(list.map(({ event: { id } }) => id)).toEqual(["new", "old"]);
  });

  it("lists a change once even when it was recorded for several watches", () => {
    const list = recentSaleChanges(
      [
        event({ id: "favorite", watchKind: "favorite" }),
        event({ id: "alert", watchKind: "alert_match", watchId: "watch-2" }),
        event({ id: "workspace", watchKind: "workspace", watchId: "watch-3" }),
      ],
      followed,
      { now },
    );
    expect(list).toHaveLength(1);
  });

  it("keeps two different changes of the same sale", () => {
    const list = recentSaleChanges(
      [
        event({ id: "a" }),
        event({ id: "b", fingerprint: "price_changed:startingPriceEur:100000:90000" }),
      ],
      followed,
      { now },
    );
    expect(list).toHaveLength(2);
  });

  it("leaves out dismissed, too old and hidden-kind events", () => {
    const list = recentSaleChanges(
      [
        event({ id: "dismissed", dismissedAt: "2026-10-14T08:00:00Z" }),
        event({
          id: "too-old",
          detectedAt: new Date(
            now.getTime() - (RECENT_SALE_CHANGE_DAYS + 1) * 86_400_000,
          ).toISOString(),
          fingerprint: "old",
        }),
        event({ id: "score", eventKind: "score_changed", fingerprint: "score" }),
        event({ id: "bad-date", detectedAt: "pas une date", fingerprint: "bad" }),
      ],
      followed,
      { now },
    );
    expect(list).toEqual([]);
  });

  it("applies the masked topics of each sale", () => {
    const [change] = recentSaleChanges([event()], followed, {
      now,
      hiddenTopics: (saleId) => (saleId === "sale-1" ? new Set(["price"]) : new Set()),
    });
    expect(change.detail).toBe("Montants à confirmer.");
  });
});

describe("saleChangeDetectedOn", () => {
  it("formats the detection day in Paris time", () => {
    expect(saleChangeDetectedOn("2026-10-14T22:30:00Z")).toBe("15 octobre 2026");
    expect(saleChangeDetectedOn("n'importe quoi")).toBeNull();
  });

  it("writes the same day as formatDate", () => {
    for (const value of [
      "2026-10-14T22:30:00Z",
      "2026-03-29T00:30:00Z",
      "2026-11-05",
      "illisible",
    ]) {
      expect(saleChangeDetectedOn(value)).toBe(formatDate(value, null));
    }
  });
});

describe("ventes suivies sorties du catalogue", () => {
  it("ne rend que leur changement de statut", () => {
    const status = event({
      id: "event-2",
      saleId: "gone-1",
      eventKind: "status_changed",
      fingerprint: "status_changed:cancelled",
      changeSummary: { field: "status", previousValue: "upcoming", currentValue: "cancelled" },
    });
    const events = [event({ saleId: "gone-1" }), status, { ...status, saleId: "gone-2" }];
    const rendered = recentSaleChanges(events, new Set(["sale-1"]), {
      now,
      withdrawnSaleIds: new Set(["gone-1"]),
    });
    expect(rendered.map(({ event: { id, saleId } }) => [id, saleId])).toEqual([
      ["event-2", "gone-1"],
    ]);
  });

  it("n'attribue à l'annonce que ce qu'elle indique elle-même", () => {
    const check = "À vérifier auprès de l’organisateur de la vente.";
    expect(withdrawnSaleText("cancelled")).toEqual({
      label: "Vente annulée",
      detail: `L’annonce l’indique. ${check}`,
    });
    expect(withdrawnSaleText("withdrawn")).toEqual({
      label: "Vente retirée",
      detail: `L’annonce l’indique. ${check}`,
    });
    expect(withdrawnSaleText("source_absence")).toEqual({
      label: "Annonce disparue de la source",
      detail: check,
    });
  });
});
