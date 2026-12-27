import { describe, expect, it } from "vitest";
import {
  assertAlertNotificationDispatchComplete,
  buildAlertNotificationDispatchPatch,
  buildAlertNotificationRows,
  notificationKindForFrequency,
  scheduledForFrequency,
  selectDueEmailAlertNotifications,
  selectDueAlertNotificationIds,
  type AlertNotificationMatchInput,
} from "@/lib/alert-notifications";
import type { Database } from "@/integrations/supabase/types";
import type { UserAlert } from "@/lib/types";

type NotificationRow = Database["public"]["Tables"]["user_alert_notifications"]["Row"];

function makeMatch(
  overrides: Partial<AlertNotificationMatchInput> = {},
): AlertNotificationMatchInput {
  return {
    id: "match-1",
    alertId: "alert-1",
    alertName: "Bordeaux décoté",
    saleId: "sale-1",
    saleTitle: "Maison judiciaire",
    city: "Bordeaux",
    department: "33",
    startingPriceEur: 100_000,
    saleDate: "2026-08-01T09:00:00.000Z",
    surfaceM2: 85,
    surfaceKind: "recorded",
    reasons: ["décote", "DPE C"],
    marketDiscountPct: 32,
    matchedAt: "2026-07-06T10:00:00.000Z",
    ...overrides,
  };
}

describe("alert notifications", () => {
  it("maps alert frequency to notification kind and schedule", () => {
    const now = new Date("2026-07-06T10:15:00.000Z");

    // "instant" never existed as real-time delivery: it behaves as the daily digest.
    expect(notificationKindForFrequency("instant")).toBe("daily_digest");
    expect(notificationKindForFrequency("daily")).toBe("daily_digest");
    expect(notificationKindForFrequency("weekly")).toBe("weekly_digest");
    expect(scheduledForFrequency("instant", now)).toBe("2026-07-07T07:00:00.000Z");
    expect(scheduledForFrequency("daily", now)).toBe("2026-07-07T07:00:00.000Z");
    expect(scheduledForFrequency("weekly", now)).toBe("2026-07-13T07:00:00.000Z");
  });

  it("schedules a match detected before 07:00 UTC the same day, otherwise the next day", () => {
    // Passage smart-alerts de 06:15 UTC : échu pour le passage de 07:30 du jour même.
    const morning = new Date("2026-07-07T06:15:00.000Z");
    expect(scheduledForFrequency("daily", morning)).toBe("2026-07-07T07:00:00.000Z");
    expect(scheduledForFrequency("instant", morning)).toBe("2026-07-07T07:00:00.000Z");
    expect(scheduledForFrequency("daily", new Date("2026-07-07T00:00:00.000Z"))).toBe(
      "2026-07-07T07:00:00.000Z",
    );
    // À 07:00 pile et au rattrapage de 08:15 : le lendemain.
    expect(scheduledForFrequency("daily", new Date("2026-07-07T07:00:00.000Z"))).toBe(
      "2026-07-08T07:00:00.000Z",
    );
    expect(scheduledForFrequency("daily", new Date("2026-07-07T08:15:00.000Z"))).toBe(
      "2026-07-08T07:00:00.000Z",
    );
  });

  it("keeps the weekly digest on Monday, the same day only when Monday starts before 07:00 UTC", () => {
    // Mardi 06:15 : lundi suivant. Lundi 06:15 : le jour même. Lundi 08:15 : lundi suivant.
    expect(scheduledForFrequency("weekly", new Date("2026-07-07T06:15:00.000Z"))).toBe(
      "2026-07-13T07:00:00.000Z",
    );
    expect(scheduledForFrequency("weekly", new Date("2026-07-06T06:15:00.000Z"))).toBe(
      "2026-07-06T07:00:00.000Z",
    );
    expect(scheduledForFrequency("weekly", new Date("2026-07-06T08:15:00.000Z"))).toBe(
      "2026-07-13T07:00:00.000Z",
    );
  });

  it("builds idempotent notification insert rows from persisted matches", () => {
    const rows = buildAlertNotificationRows({
      userId: "user-1",
      matches: [makeMatch(), makeMatch({ id: null, saleId: "sale-2" })],
      alerts: [{ id: "alert-1", alert_frequency: "instant" as UserAlert["alert_frequency"] }],
      now: new Date("2026-07-06T10:15:00.000Z"),
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: "user-1",
      alert_id: "alert-1",
      match_id: "match-1",
      sale_id: "sale-1",
      notification_kind: "daily_digest",
      delivery_channel: "in_app",
      delivery_status: "queued",
      scheduled_for: "2026-07-07T07:00:00.000Z",
      sent_at: null,
    });
  });

  it("adds queued email notification rows only when email consent is enabled", () => {
    const rows = buildAlertNotificationRows({
      userId: "user-1",
      matches: [makeMatch()],
      alerts: [{ id: "alert-1", alert_frequency: "instant" as UserAlert["alert_frequency"] }],
      now: new Date("2026-07-06T10:15:00.000Z"),
      includeEmail: true,
    });

    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.delivery_channel)).toEqual(["in_app", "email"]);
    expect(rows[1]).toMatchObject({
      delivery_channel: "email",
      delivery_status: "queued",
      sent_at: null,
      scheduled_for: "2026-07-07T07:00:00.000Z",
    });
  });

  it("garde dans le résumé la surface de la vente et sa nature, que l'e-mail relit pour le rendement", () => {
    const rows = buildAlertNotificationRows({
      userId: "user-1",
      matches: [makeMatch({ surfaceM2: 20, surfaceKind: "estimated", reasons: ["rendement"] })],
      alerts: [{ id: "alert-1", alert_frequency: "daily" }],
      now: new Date("2026-07-06T10:15:00.000Z"),
      includeEmail: true,
    });
    for (const row of rows) {
      expect(row.notification_snapshot).toMatchObject({
        sale: { surfaceM2: 20, surfaceKind: "estimated" },
        match: { reasons: ["rendement"] },
      });
    }
  });

  it("selects only due in-app queued notifications in scheduled order", () => {
    const ids = selectDueAlertNotificationIds({
      now: new Date("2026-07-06T10:15:00.000Z"),
      limit: 2,
      notifications: [
        {
          id: "future",
          delivery_channel: "in_app",
          delivery_status: "queued",
          scheduled_for: "2026-07-06T10:16:00.000Z",
        },
        {
          id: "email",
          delivery_channel: "email",
          delivery_status: "queued",
          scheduled_for: "2026-07-06T09:00:00.000Z",
        },
        {
          id: "already-sent",
          delivery_channel: "in_app",
          delivery_status: "sent",
          scheduled_for: "2026-07-06T08:00:00.000Z",
        },
        {
          id: "second",
          delivery_channel: "in_app",
          delivery_status: "queued",
          scheduled_for: "2026-07-06T10:00:00.000Z",
        },
        {
          id: "first",
          delivery_channel: "in_app",
          delivery_status: "queued",
          scheduled_for: "2026-07-06T07:00:00.000Z",
        },
        {
          id: "third-after-limit",
          delivery_channel: "in_app",
          delivery_status: "queued",
          scheduled_for: "2026-07-06T10:10:00.000Z",
        },
      ],
    });

    expect(ids).toEqual(["first", "second"]);
  });

  it("selects only due email queued notifications in scheduled order", () => {
    const notifications: NotificationRow[] = [
      makeNotificationRow({
        id: "future",
        delivery_channel: "email",
        scheduled_for: "2026-07-06T10:16:00.000Z",
      }),
      makeNotificationRow({
        id: "in-app",
        delivery_channel: "in_app",
        scheduled_for: "2026-07-06T09:00:00.000Z",
      }),
      makeNotificationRow({
        id: "sent-email",
        delivery_channel: "email",
        delivery_status: "sent",
        scheduled_for: "2026-07-06T08:00:00.000Z",
      }),
      makeNotificationRow({
        id: "second",
        delivery_channel: "email",
        scheduled_for: "2026-07-06T10:00:00.000Z",
      }),
      makeNotificationRow({
        id: "first",
        delivery_channel: "email",
        scheduled_for: "2026-07-06T07:00:00.000Z",
      }),
    ];

    expect(
      selectDueEmailAlertNotifications({
        notifications,
        now: new Date("2026-07-06T10:15:00.000Z"),
        limit: 2,
      }).map((notification) => notification.id),
    ).toEqual(["first", "second"]);
  });

  it("builds the dispatch patch used by the cron worker", () => {
    expect(buildAlertNotificationDispatchPatch(new Date("2026-07-06T10:15:00.000Z"))).toEqual({
      delivery_status: "sent",
      sent_at: "2026-07-06T10:15:00.000Z",
      updated_at: "2026-07-06T10:15:00.000Z",
    });
  });
});

function makeNotificationRow(overrides: Partial<NotificationRow>): NotificationRow {
  return {
    id: "notification-1",
    user_id: "user-1",
    alert_id: "alert-1",
    match_id: "match-1",
    sale_id: "sale-1",
    notification_kind: "instant_match",
    delivery_channel: "in_app",
    delivery_status: "queued",
    scheduled_for: "2026-07-06T10:00:00.000Z",
    sent_at: null,
    read_at: null,
    dismissed_at: null,
    notification_snapshot: {},
    created_at: "2026-07-06T09:00:00.000Z",
    updated_at: "2026-07-06T09:00:00.000Z",
    ...overrides,
  };
}

describe("Discovery notifications", () => {
  it("queues the weekly email of a free alert without premium content", () => {
    const rows = buildAlertNotificationRows({
      userId: "user-1",
      matches: [
        makeMatch({
          saleTitle: "Private title",
          marketDiscountPct: 45,
          reasons: ["Private analysis"],
        }),
      ],
      alerts: [{ id: "alert-1", alert_frequency: "weekly" }],
      includeEmail: true,
      discovery: true,
    });
    expect(rows.map((row) => row.delivery_channel)).toEqual(["in_app", "email"]);
    for (const row of rows) {
      expect(row.notification_snapshot).toMatchObject({
        audience: "discovery",
        sale: { title: "Vente immobilière" },
        match: { marketDiscountPct: null, reasons: ["Critères publics correspondants"] },
      });
    }
    expect(JSON.stringify(rows)).not.toContain("Private");
  });

  it("groupe en hebdomadaire une alerte encore quotidienne d'un compte Découverte (fin d'essai)", () => {
    const rows = buildAlertNotificationRows({
      userId: "user-1",
      matches: [makeMatch()],
      alerts: [{ id: "alert-1", alert_frequency: "daily" }],
      // Vendredi 06/11/2026 : le récapitulatif part le lundi suivant, jamais le lendemain.
      now: new Date("2026-11-06T06:15:00.000Z"),
      includeEmail: true,
      discovery: true,
    });
    expect(rows.map((row) => row.delivery_channel)).toEqual(["in_app", "email"]);
    for (const row of rows) {
      expect(row).toMatchObject({
        notification_kind: "weekly_digest",
        scheduled_for: "2026-11-09T07:00:00.000Z",
      });
      expect(row.notification_snapshot).toMatchObject({ alert: { frequency: "weekly" } });
    }
  });
});

describe("passage d'envoi des alertes : échecs partiels", () => {
  const base = {
    emailCandidateCount: 10,
    emailDispatchedCount: 10,
    emailFailedCount: 0,
    emailLeftInQueueCount: 0,
    emailProviderConfigured: true,
    emailMissingConfig: [] as string[],
  };

  it("réussit quand aucun e-mail n'est dû, même sans configuration d'envoi", () => {
    expect(() =>
      assertAlertNotificationDispatchComplete({
        ...base,
        emailCandidateCount: 0,
        emailProviderConfigured: false,
      }),
    ).not.toThrow();
  });

  it("échoue quand au moins un e-mail est dû et que l'envoi n'est pas configuré", () => {
    expect(() =>
      assertAlertNotificationDispatchComplete({
        ...base,
        emailCandidateCount: 1,
        emailProviderConfigured: false,
        emailMissingConfig: ["RESEND_API_KEY", "ALERT_EMAIL_FROM"],
      }),
    ).toThrow(
      "Alertes e-mail : 1 envoi(s) dû(s) mais l'envoi d'e-mails n'est pas configuré (variable(s) manquante(s) : RESEND_API_KEY, ALERT_EMAIL_FROM).",
    );
  });

  it("échoue sans liste de variables quand elle est vide", () => {
    expect(() =>
      assertAlertNotificationDispatchComplete({ ...base, emailProviderConfigured: false }),
    ).toThrow("n'est pas configuré.");
  });

  it("réussit sous 20 % d'e-mails en échec", () => {
    expect(() =>
      assertAlertNotificationDispatchComplete({ ...base, emailFailedCount: 1 }),
    ).not.toThrow();
  });

  it("échoue à 20 % d'e-mails en échec ou plus", () => {
    expect(() =>
      assertAlertNotificationDispatchComplete({
        ...base,
        emailDispatchedCount: 8,
        emailFailedCount: 2,
      }),
    ).toThrow("Alertes e-mail : 2 envoi(s) en échec sur 10 tenté(s) (seuil 20 %).");
    expect(() =>
      assertAlertNotificationDispatchComplete({
        ...base,
        emailCandidateCount: 1,
        emailDispatchedCount: 0,
        emailFailedCount: 1,
      }),
    ).toThrow();
  });

  it("compte les échecs sur les e-mails tentés, pas sur ceux retirés de la file", () => {
    // 100 dus, dont 96 ventes closes ou reportées : 1 échec sur 4 tentés.
    expect(() =>
      assertAlertNotificationDispatchComplete({
        ...base,
        emailCandidateCount: 100,
        emailDispatchedCount: 3,
        emailFailedCount: 1,
      }),
    ).toThrow("1 envoi(s) en échec sur 4 tenté(s)");
  });

  it("échoue dès qu'un e-mail reste en file après un échec", () => {
    expect(() =>
      assertAlertNotificationDispatchComplete({ ...base, emailLeftInQueueCount: 1 }),
    ).toThrow(
      "Alertes e-mail : 1 envoi(s) laissé(s) en file après une lecture ou une écriture en échec.",
    );
  });

  it("réussit quand tous les e-mails sont partis", () => {
    expect(() => assertAlertNotificationDispatchComplete(base)).not.toThrow();
  });
});
