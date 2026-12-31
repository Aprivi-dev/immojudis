import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;
const store = vi.hoisted(() => ({
  /** Lignes par table, une par compte (`user_id`), comme les tables touchées par les retraits. */
  tables: new Map<string, Map<string, Record<string, unknown>>>(),
  notifications: [] as Record<string, unknown>[],
  /** Chaque objet envoyé par `upsert`, avec sa table : ce que le code écrit, tel quel. */
  writes: [] as Array<{ table: string; row: Record<string, unknown> }>,
  /** Réponse de la base à une annulation d'envois en file. */
  updateError: null as { code: string; message: string } | null,
}));

// Base minimale en mémoire : `upsert` fusionne par compte dans sa table, `select().eq().maybeSingle()`
// lit la ligne du compte, `update().eq()…` modifie les envois d'alerte qui correspondent. Elle ne
// reproduit aucun déclencheur : les dates que la base pose elle-même (retraits de
// `user_notification_preferences`) ne se vérifient pas ici mais dans les tests pgTAP (945 pour les
// alertes par email). Ce fichier prouve ce que le code TypeScript écrit, et ce qu'il décide seul.
vi.mock("@/integrations/supabase/client.server", () => {
  const table = (name: string) => {
    if (!store.tables.has(name)) store.tables.set(name, new Map());
    return store.tables.get(name)!;
  };
  return {
    supabaseAdmin: {
      from(name: string) {
        return {
          upsert(row: Row) {
            store.writes.push({ table: name, row });
            const key = String(row.user_id);
            const merged = { ...table(name).get(key), ...row };
            table(name).set(key, merged);
            const written: Record<string, unknown> = {
              select: () => written,
              single: () => Promise.resolve({ data: merged, error: null }),
              then: (ok: (value: unknown) => unknown, ko: (reason: unknown) => unknown) =>
                Promise.resolve({ error: null }).then(ok, ko),
            };
            return written;
          },
          select() {
            const filters: Array<[string, unknown]> = [];
            const builder: Record<string, unknown> = {
              eq(column: string, value: unknown) {
                filters.push([column, value]);
                return builder;
              },
              maybeSingle: () =>
                Promise.resolve({
                  data:
                    [...table(name).values()].find((row) =>
                      filters.every(([column, value]) => row[column] === value),
                    ) ?? null,
                  error: null,
                }),
            };
            return builder;
          },
          update(patch: Row) {
            const filters: Array<[string, unknown]> = [];
            const builder: Record<string, unknown> = {
              eq(column: string, value: unknown) {
                filters.push([column, value]);
                return builder;
              },
              then(ok: (value: unknown) => unknown, ko: (reason: unknown) => unknown) {
                for (const row of name === "user_alert_notifications" ? store.notifications : []) {
                  if (filters.every(([column, value]) => row[column] === value))
                    Object.assign(row, patch);
                }
                return Promise.resolve({ error: store.updateError }).then(ok, ko);
              },
            };
            return builder;
          },
        };
      },
    },
  };
});

import { revokeAllEmailConsents } from "@/lib/account-email-delivery-events";
import {
  revokeEmailAlertConsent,
  revokeMarketingEmailsConsent,
  revokeSaleReminderConsent,
  revokeSaleResultsConsent,
  revokeWeeklyDigestConsent,
} from "@/lib/email-alerts";
import { errorCode } from "@/lib/log-error-code";

beforeEach(() => {
  store.tables.clear();
  store.notifications.length = 0;
  store.writes.length = 0;
  store.updateError = null;
});

it("une annulation d'envois en échec garde le code de la base, que les journaux écrivent", async () => {
  store.updateError = { code: "57014", message: "canceling statement" };
  const error = await revokeEmailAlertConsent({
    userId: "user-1",
    source: "unsubscribe_link",
  }).catch((failure: unknown) => failure);
  expect(errorCode(error)).toBe("57014");
});

describe("retrait des consentements : ce que le code écrit quand Resend rejoue l'évènement", () => {
  it("au rejeu du lendemain, n'écrit aucune preuve de consentement et n'annule que les envois en file du compte", async () => {
    store.tables.set(
      "user_notification_preferences",
      new Map([
        [
          "user-1",
          {
            user_id: "user-1",
            alert_email_enabled: true,
            consent_source: "alert_creation",
            sale_reminders_enabled: true,
            weekly_digest_enabled: true,
            sale_results_enabled: true,
            marketing_emails_enabled: true,
          },
        ],
      ]),
    );
    store.tables.set(
      "offer_opening_notifications",
      new Map([
        [
          "user-1",
          {
            user_id: "user-1",
            notify_enabled: true,
            consented_at: "2026-10-20T10:00:00.000Z",
            consent_text_version: "offer-opening-v1",
          },
        ],
      ]),
    );
    store.notifications.push(
      { user_id: "user-1", delivery_channel: "email", delivery_status: "queued" },
      { user_id: "user-1", delivery_channel: "email", delivery_status: "sent" },
      { user_id: "user-2", delivery_channel: "email", delivery_status: "queued" },
    );

    await revokeAllEmailConsents(
      "user-1",
      "bounce_permanent",
      new Date("2026-11-01T10:00:00.000Z"),
    );
    await revokeAllEmailConsents(
      "user-1",
      "bounce_permanent",
      new Date("2026-11-02T10:00:00.000Z"),
    );

    // Le code n'écrase ni n'invente aucune preuve d'un consentement donné : ni sa date, ni la version
    // du texte, ni sa source. La date du retrait, elle, est celle de la base (pgTAP 945, 550, 630, 922).
    const preferenceWrites = store.writes.filter(
      (write) => write.table === "user_notification_preferences",
    );
    expect(preferenceWrites.length).toBeGreaterThan(0);
    for (const { row } of preferenceWrites) {
      expect(
        Object.keys(row).filter(
          (column) =>
            column === "consent_source" ||
            column.endsWith("_consented_at") ||
            column.endsWith("_consent_text_version"),
        ),
      ).toEqual([]);
    }
    expect(store.tables.get("user_notification_preferences")?.size).toBe(1);
    expect(store.tables.get("user_notification_preferences")?.get("user-1")).toMatchObject({
      alert_email_enabled: false,
      alert_email_revocation_source: "email_bounce",
      consent_source: "alert_creation",
      sale_reminders_enabled: false,
      weekly_digest_enabled: false,
      sale_results_enabled: false,
      marketing_emails_enabled: false,
    });
    // C8 : l'avis de fin d'essai (J+5) et l'email d'ouverture ne partent plus vers cette adresse.
    expect([...(store.tables.get("launch_offer_end_notice_optouts")?.keys() ?? [])]).toEqual([
      "user-1",
    ]);
    // L'email unique de prise en main non plus, par sa propre liste d'exclusion.
    expect([...(store.tables.get("onboarding_email_optouts")?.keys() ?? [])]).toEqual(["user-1"]);
    // Ni celui des ventes débloquées complétées.
    expect([...(store.tables.get("sale_completion_email_optouts")?.keys() ?? [])]).toEqual([
      "user-1",
    ]);
    // La demande d'ouverture, elle, garde par le code la date du premier retrait.
    expect(store.tables.get("offer_opening_notifications")?.get("user-1")).toMatchObject({
      notify_enabled: false,
      revoked_at: "2026-11-01T10:00:00.000Z",
    });
    expect(store.notifications.map((row) => row.delivery_status)).toEqual([
      "cancelled",
      "sent",
      "queued",
    ]);
  });
});

describe("retrait de la demande d'ouverture et de l'avis de fin d'essai (C8)", () => {
  const FIRST = new Date("2026-11-01T10:00:00.000Z");
  const NEXT_DAY = new Date("2026-11-02T10:00:00.000Z");
  /** Demande d'ouverture active, avec les réponses facultatives au questionnaire. */
  const openingRequest = (userId: string) => ({
    user_id: userId,
    notify_enabled: true,
    consented_at: "2026-10-20T10:00:00.000Z",
    revoked_at: null,
    consent_text_version: "offer-opening-v1",
    survey_profile: "investor",
    survey_sales_per_month: 2,
    survey_price_too_expensive_eur: 90,
    survey_price_cheap_eur: 20,
    survey_interview_accepted: true,
    survey_interview_consented_at: "2026-10-20T10:05:00.000Z",
    survey_text_version: "survey-v1",
    survey_answered_at: "2026-10-20T10:05:00.000Z",
  });

  it("garde la date du premier retrait au rejeu du lendemain, vide le questionnaire, et ne touche pas un autre compte", async () => {
    store.tables.set(
      "offer_opening_notifications",
      new Map([
        ["user-1", openingRequest("user-1")],
        ["user-2", openingRequest("user-2")],
      ]),
    );
    store.tables.set(
      "user_notification_preferences",
      new Map([["user-2", { user_id: "user-2", alert_email_enabled: true }]]),
    );
    const otherAccountBefore = JSON.stringify([
      store.tables.get("offer_opening_notifications")?.get("user-2"),
      store.tables.get("user_notification_preferences")?.get("user-2"),
    ]);

    await revokeAllEmailConsents("user-1", "complaint", FIRST);
    // Resend rejoue l'évènement le lendemain (ou un second rebond arrive) : rien ne se redate.
    await revokeAllEmailConsents("user-1", "complaint", NEXT_DAY);

    const withdrawn = store.tables.get("offer_opening_notifications")?.get("user-1");
    expect(withdrawn).toMatchObject({
      notify_enabled: false,
      revoked_at: FIRST.toISOString(),
      // La preuve du consentement reste ; les réponses facultatives partent avec la demande.
      consented_at: "2026-10-20T10:00:00.000Z",
      consent_text_version: "offer-opening-v1",
      survey_profile: null,
      survey_sales_per_month: null,
      survey_price_too_expensive_eur: null,
      survey_price_cheap_eur: null,
      survey_interview_accepted: false,
      survey_interview_consented_at: null,
      survey_text_version: null,
      survey_answered_at: null,
    });
    expect([...(store.tables.get("launch_offer_end_notice_optouts")?.keys() ?? [])]).toEqual([
      "user-1",
    ]);
    // Le second compte n'est ni retiré de la liste d'attente, ni désinscrit, ni exclu de l'avis J+5.
    expect(
      JSON.stringify([
        store.tables.get("offer_opening_notifications")?.get("user-2"),
        store.tables.get("user_notification_preferences")?.get("user-2"),
      ]),
    ).toBe(otherAccountBefore);
    expect(store.tables.get("launch_offer_end_notice_optouts")?.has("user-2")).toBe(false);
  });
});

describe("retrait d'un consentement par le lien de son email", () => {
  it.each([
    ["rappels d'audience", revokeSaleReminderConsent, "sale_reminders_enabled"],
    ["« Ma semaine »", revokeWeeklyDigestConsent, "weekly_digest_enabled"],
    ["alerte de résultat", revokeSaleResultsConsent, "sale_results_enabled"],
    ["nouveautés et offres", revokeMarketingEmailsConsent, "marketing_emails_enabled"],
  ])(
    "%s : écrit seulement l'état décoché de ce consentement, sans date",
    async (_label, revoke, column) => {
      await revoke({ userId: "user-1" });
      expect(store.writes).toEqual([
        { table: "user_notification_preferences", row: { user_id: "user-1", [column]: false } },
      ]);
    },
  );
});
