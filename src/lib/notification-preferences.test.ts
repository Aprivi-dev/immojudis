import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

// L'écriture se fait avec le rôle de service (`supabaseAdmin`), la lecture avec le rôle de la personne.
const mocks = vi.hoisted(() => ({ upsert: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: () => ({ upsert: mocks.upsert }) },
}));
import {
  type AlertEmailRevocationSource,
  buildAlertEmailPreferencePatch,
  buildSaleReminderPreferencePatch,
  canCreateEmailAlertNotification,
  notificationPreferenceUpdateSchema,
  SALE_REMINDERS_CONSENT_TEXT_VERSION,
  SALE_REMINDERS_NOT_OFFERED_MESSAGE,
  SALE_RESULTS_CONSENT_TEXT_VERSION,
  WEEKLY_DIGEST_CONSENT_TEXT_VERSION,
  updateNotificationPreferences,
  upsertNotificationPreferences,
} from "@/lib/notification-preferences";

describe("versions des textes de consentement", () => {
  it("ont changé avec les libellés de la relecture juridique du 20/10/2026 (retrait avant la case, aucun envoi garanti)", () => {
    // Chaque libellé a sa version : un consentement donné avant n'est pas réputé donné à ce texte.
    expect(SALE_REMINDERS_CONSENT_TEXT_VERSION).toBe("2026-10-20.2");
    expect(WEEKLY_DIGEST_CONSENT_TEXT_VERSION).toBe("2026-10-20.2");
    expect(SALE_RESULTS_CONSENT_TEXT_VERSION).toBe("2026-10-20.2");
  });
});

describe("notification preferences", () => {
  it("validates preference updates", () => {
    expect(
      notificationPreferenceUpdateSchema.parse({
        alertEmailEnabled: true,
      }),
    ).toEqual({
      alertEmailEnabled: true,
      consentSource: "settings",
    });
  });

  it("date le premier consentement aux alertes, puis redate chaque réinscription après un retrait", () => {
    const first = buildAlertEmailPreferencePatch({
      current: {
        alertEmailEnabled: false,
        alertEmailConsentedAt: null,
        alertEmailRevokedAt: null,
      },
      enabled: true,
      consentSource: "alert_creation",
      timestamp: "2026-07-06T10:00:00.000Z",
    });

    // La source du consentement s'écrit avec lui. La version du texte est toujours envoyée, nulle tant
    // que le propriétaire n'a pas choisi les versions : une réinscription ne reprend pas celle d'avant.
    expect(first).toEqual({
      alert_email_enabled: true,
      consent_source: "alert_creation",
      alert_email_consent_text_version: null,
      alert_email_consented_at: "2026-07-06T10:00:00.000Z",
      alert_email_revoked_at: null,
    });

    const second = buildAlertEmailPreferencePatch({
      current: {
        alertEmailEnabled: false,
        alertEmailConsentedAt: "2026-07-06T10:00:00.000Z",
        alertEmailRevokedAt: "2026-07-06T12:00:00.000Z",
      },
      enabled: true,
      consentSource: "settings",
      timestamp: "2026-07-07T10:00:00.000Z",
    });

    expect(second.alert_email_consented_at).toBe("2026-07-07T10:00:00.000Z");
    expect(second.alert_email_revoked_at).toBeNull();
    expect(second).toHaveProperty("alert_email_consent_text_version", null);
  });

  it("garde la date du consentement en cours quand les alertes sont déjà actives", () => {
    expect(
      buildAlertEmailPreferencePatch({
        current: {
          alertEmailEnabled: true,
          alertEmailConsentedAt: "2026-07-06T10:00:00.000Z",
          alertEmailRevokedAt: null,
        },
        enabled: true,
        consentSource: "settings",
        timestamp: "2026-07-07T10:00:00.000Z",
      }).alert_email_consented_at,
    ).toBe("2026-07-06T10:00:00.000Z");
  });

  it("date le retrait seulement quand les alertes étaient actives, le note « réglages » et garde la source du consentement", () => {
    expect(
      buildAlertEmailPreferencePatch({
        current: {
          alertEmailEnabled: true,
          alertEmailConsentedAt: "2026-07-06T10:00:00.000Z",
          alertEmailRevokedAt: null,
        },
        enabled: false,
        consentSource: "settings",
        timestamp: "2026-07-06T12:00:00.000Z",
      }),
    ).toEqual({
      alert_email_enabled: false,
      alert_email_consented_at: "2026-07-06T10:00:00.000Z",
      alert_email_revoked_at: "2026-07-06T12:00:00.000Z",
      alert_email_revocation_source: "settings",
    });
    expect(
      buildAlertEmailPreferencePatch({
        current: {
          alertEmailEnabled: false,
          alertEmailConsentedAt: "2026-07-06T10:00:00.000Z",
          alertEmailRevokedAt: "2026-07-06T12:00:00.000Z",
        },
        enabled: false,
        consentSource: "settings",
        timestamp: "2026-07-08T12:00:00.000Z",
      }).alert_email_revoked_at,
    ).toBe("2026-07-06T12:00:00.000Z");
  });

  it("allows email notification creation only with enabled consent timestamp", () => {
    expect(
      canCreateEmailAlertNotification({
        alertEmailEnabled: true,
        alertEmailConsentedAt: "2026-07-06T10:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      canCreateEmailAlertNotification({
        alertEmailEnabled: true,
        alertEmailConsentedAt: null,
      }),
    ).toBe(false);
  });

  it("accepte une mise à jour des seuls rappels d'audience, et refuse une mise à jour vide", () => {
    expect(notificationPreferenceUpdateSchema.parse({ saleRemindersEnabled: true })).toEqual({
      saleRemindersEnabled: true,
      consentSource: "settings",
    });
    expect(notificationPreferenceUpdateSchema.safeParse({}).success).toBe(false);
    expect(
      notificationPreferenceUpdateSchema.safeParse({ consentSource: "settings" }).success,
    ).toBe(false);
  });

  it("refuse les voies de consentement « import » et « admin » venant du navigateur", () => {
    for (const consentSource of ["import", "admin"]) {
      expect(
        notificationPreferenceUpdateSchema.safeParse({ alertEmailEnabled: true, consentSource })
          .success,
      ).toBe(false);
    }
  });
});

describe("rappels d'audience : consentement distinct", () => {
  const never = {
    saleRemindersEnabled: false,
    saleRemindersConsentedAt: null,
    saleRemindersRevokedAt: null,
  };

  it("date le premier consentement, puis redate chaque nouveau consentement après un retrait", () => {
    expect(
      buildSaleReminderPreferencePatch({
        current: never,
        enabled: true,
        timestamp: "2026-10-19T10:00:00.000Z",
      }),
    ).toEqual({
      sale_reminders_enabled: true,
      sale_reminders_consented_at: "2026-10-19T10:00:00.000Z",
      sale_reminders_revoked_at: null,
    });

    expect(
      buildSaleReminderPreferencePatch({
        current: {
          saleRemindersEnabled: false,
          saleRemindersConsentedAt: "2026-10-19T10:00:00.000Z",
          saleRemindersRevokedAt: "2026-10-20T10:00:00.000Z",
        },
        enabled: true,
        timestamp: "2026-10-21T10:00:00.000Z",
      }),
    ).toMatchObject({
      sale_reminders_consented_at: "2026-10-21T10:00:00.000Z",
      sale_reminders_revoked_at: null,
    });
  });

  it("garde la date d'origine quand les rappels sont déjà actifs", () => {
    expect(
      buildSaleReminderPreferencePatch({
        current: {
          saleRemindersEnabled: true,
          saleRemindersConsentedAt: "2026-10-19T10:00:00.000Z",
          saleRemindersRevokedAt: null,
        },
        enabled: true,
        timestamp: "2026-10-21T10:00:00.000Z",
      }).sale_reminders_consented_at,
    ).toBe("2026-10-19T10:00:00.000Z");
  });

  it("date le retrait seulement quand les rappels étaient actifs", () => {
    expect(
      buildSaleReminderPreferencePatch({
        current: {
          saleRemindersEnabled: true,
          saleRemindersConsentedAt: "2026-10-19T10:00:00.000Z",
          saleRemindersRevokedAt: null,
        },
        enabled: false,
        timestamp: "2026-10-20T10:00:00.000Z",
      }),
    ).toEqual({
      sale_reminders_enabled: false,
      sale_reminders_consented_at: "2026-10-19T10:00:00.000Z",
      sale_reminders_revoked_at: "2026-10-20T10:00:00.000Z",
    });
    expect(
      buildSaleReminderPreferencePatch({
        current: never,
        enabled: false,
        timestamp: "2026-10-20T10:00:00.000Z",
      }).sale_reminders_revoked_at,
    ).toBeNull();
  });

  it("ne mélange pas les deux consentements dans le patch", () => {
    const alerts = buildAlertEmailPreferencePatch({
      current: { alertEmailEnabled: false, alertEmailConsentedAt: null, alertEmailRevokedAt: null },
      enabled: true,
      consentSource: "settings",
      timestamp: "2026-10-19T10:00:00.000Z",
    });
    expect(Object.keys(alerts).some((key) => key.startsWith("sale_reminders"))).toBe(false);
    const reminders = buildSaleReminderPreferencePatch({
      current: never,
      enabled: true,
      timestamp: "2026-10-19T10:00:00.000Z",
    });
    expect(Object.keys(reminders).some((key) => key.startsWith("alert_email"))).toBe(false);
  });
});

describe("rappels d'audience : activation seulement quand l'envoi est proposé", () => {
  afterEach(() => vi.unstubAllEnvs());

  function fakeAuth(isAdmin: boolean, row: Record<string, unknown> | null = null) {
    const upsert = mocks.upsert;
    upsert.mockReset();
    upsert.mockImplementation((patch: Record<string, unknown>) => ({
      select: () => ({ single: async () => ({ data: { ...patch }, error: null }) }),
    }));
    // Une écriture avec le rôle de la personne serait refusée par la base : elle ne doit pas avoir lieu.
    const userUpsert = vi.fn();
    const auth = {
      userId: "user-1",
      isAdmin,
      supabase: {
        from: () => ({
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
          upsert: userUpsert,
        }),
      },
    };
    return { auth: auth as never, upsert, userUpsert };
  }

  const activate = { saleRemindersEnabled: true, consentSource: "settings" as const };
  const NOW = new Date("2026-10-21T10:00:00.000Z");

  it.each([
    ["sans variable (off)", undefined, false],
    ["off", "off", true],
    ["internal pour un compte qui n'est pas administrateur", "internal", false],
  ])("refuse l'activation : %s", async (_label, mode, isAdmin) => {
    if (mode) vi.stubEnv("SALE_REMINDERS_MODE", mode);
    const { auth, upsert } = fakeAuth(isAdmin);
    await expect(
      updateNotificationPreferences({ auth, input: activate, now: NOW }),
    ).rejects.toMatchObject({
      status: 409,
      message: SALE_REMINDERS_NOT_OFFERED_MESSAGE,
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("accepte l'activation en mode internal pour un administrateur et en mode on", async () => {
    vi.stubEnv("SALE_REMINDERS_MODE", "internal");
    const admin = fakeAuth(true);
    await updateNotificationPreferences({ auth: admin.auth, input: activate, now: NOW });
    expect(admin.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        sale_reminders_enabled: true,
        sale_reminders_consented_at: NOW.toISOString(),
      }),
      { onConflict: "user_id" },
    );

    vi.stubEnv("SALE_REMINDERS_MODE", "on");
    const user = fakeAuth(false);
    await updateNotificationPreferences({ auth: user.auth, input: activate, now: NOW });
    expect(user.upsert).toHaveBeenCalledTimes(1);
  });

  it("écrit avec le rôle de service, jamais avec celui de la personne (consentements, version du texte)", async () => {
    vi.stubEnv("SALE_REMINDERS_MODE", "on");
    const { auth, upsert, userUpsert } = fakeAuth(false);
    await updateNotificationPreferences({ auth, input: activate, now: NOW });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0]).toMatchObject({ user_id: "user-1" });
    expect(userUpsert).not.toHaveBeenCalled();

    // Même les alertes par email passent par la route, avec l'identifiant du jeton.
    const alerts = fakeAuth(false);
    await updateNotificationPreferences({
      auth: alerts.auth,
      input: { alertEmailEnabled: true, consentSource: "settings" },
      now: NOW,
    });
    expect(alerts.upsert.mock.calls[0][0]).toMatchObject({ user_id: "user-1" });
    expect(alerts.userUpsert).not.toHaveBeenCalled();
  });

  it("renseigne côté serveur la version du texte consenti, seulement à l'activation", async () => {
    vi.stubEnv("SALE_REMINDERS_MODE", "on");
    const enabling = fakeAuth(false);
    await updateNotificationPreferences({ auth: enabling.auth, input: activate, now: NOW });
    expect(enabling.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        sale_reminders_consent_text_version: SALE_REMINDERS_CONSENT_TEXT_VERSION,
      }),
      { onConflict: "user_id" },
    );

    const revoking = fakeAuth(false, {
      sale_reminders_enabled: true,
      sale_reminders_consented_at: "2026-10-19T10:00:00.000Z",
      sale_reminders_revoked_at: null,
    });
    await updateNotificationPreferences({
      auth: revoking.auth,
      input: { saleRemindersEnabled: false, consentSource: "settings" },
      now: NOW,
    });
    expect(revoking.upsert.mock.calls[0][0]).not.toHaveProperty(
      "sale_reminders_consent_text_version",
    );

    // Une mise à jour des seules alertes ne touche pas à la version du texte des rappels.
    const alertsOnly = fakeAuth(false);
    await updateNotificationPreferences({
      auth: alertsOnly.auth,
      input: { alertEmailEnabled: true, consentSource: "settings" },
      now: NOW,
    });
    expect(alertsOnly.upsert.mock.calls[0][0]).not.toHaveProperty(
      "sale_reminders_consent_text_version",
    );
  });

  it("permet toujours de retirer le consentement, même quand l'envoi est fermé", async () => {
    const { auth, upsert } = fakeAuth(false, {
      sale_reminders_enabled: true,
      sale_reminders_consented_at: "2026-10-19T10:00:00.000Z",
      sale_reminders_revoked_at: null,
    });
    await updateNotificationPreferences({
      auth,
      input: { saleRemindersEnabled: false, consentSource: "settings" },
      now: NOW,
    });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        sale_reminders_enabled: false,
        sale_reminders_revoked_at: NOW.toISOString(),
      }),
      { onConflict: "user_id" },
    );
  });

  it("redate le consentement quand la personne reconsent après un retrait", async () => {
    vi.stubEnv("SALE_REMINDERS_MODE", "on");
    const { auth, upsert } = fakeAuth(false, {
      sale_reminders_enabled: false,
      sale_reminders_consented_at: "2026-10-19T10:00:00.000Z",
      sale_reminders_revoked_at: "2026-10-20T10:00:00.000Z",
    });
    await updateNotificationPreferences({ auth, input: activate, now: NOW });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        sale_reminders_consented_at: NOW.toISOString(),
        sale_reminders_revoked_at: null,
      }),
      { onConflict: "user_id" },
    );
  });
});

describe("écriture des préférences : avant et après la migration 20261226100000", () => {
  const revocation = {
    user_id: "user-1",
    alert_email_enabled: false,
    alert_email_revocation_source: "unsubscribe_link",
  };
  /** Chaque appel à `upsert` rend la réponse suivante de la liste. */
  function answers(...responses: Array<{ data: unknown; error: unknown }>) {
    mocks.upsert.mockReset();
    for (const response of responses) {
      mocks.upsert.mockImplementationOnce(() => ({
        select: () => ({ single: async () => response }),
      }));
    }
  }

  it("écrit la source du retrait quand la base la connaît", async () => {
    answers({ data: revocation, error: null });
    await expect(upsertNotificationPreferences(revocation)).resolves.toEqual({
      data: revocation,
      error: null,
    });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledWith(revocation, { onConflict: "user_id" });
  });

  it("réécrit sans la source du retrait tant que la colonne manque (code déployé avant la migration)", async () => {
    const missing = {
      code: "PGRST204",
      message:
        "Could not find the 'alert_email_revocation_source' column of 'user_notification_preferences' in the schema cache",
    };
    answers({ data: null, error: missing }, { data: { user_id: "user-1" }, error: null });
    const result = await upsertNotificationPreferences(revocation);
    expect(result.error).toBeNull();
    expect(mocks.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.upsert.mock.calls[1][0]).toEqual({
      user_id: "user-1",
      alert_email_enabled: false,
    });
  });

  it("reconnaît la colonne manquante avec ou sans guillemets, et la version du texte aussi", async () => {
    for (const message of [
      "Could not find the alert_email_revocation_source column of 'user_notification_preferences'",
      'Could not find the "alert_email_revocation_source" column',
      "Could not find the 'alert_email_consent_text_version' column of 'user_notification_preferences'",
    ]) {
      answers(
        { data: null, error: { code: "PGRST204", message } },
        { data: { user_id: "user-1" }, error: null },
      );
      const result = await upsertNotificationPreferences({
        ...revocation,
        alert_email_consent_text_version: null,
      });
      expect(result.error).toBeNull();
      expect(mocks.upsert).toHaveBeenCalledTimes(2);
      expect(mocks.upsert.mock.calls[1][0]).toEqual({
        user_id: "user-1",
        alert_email_enabled: false,
      });
    }
  });

  it("rend à l'appelant l'erreur du second essai : un retrait n'échoue jamais en silence", async () => {
    const missing = {
      code: "PGRST204",
      message: "Could not find the 'alert_email_revocation_source' column",
    };
    const secondFailure = { code: "08006", message: "connection failure" };
    answers({ data: null, error: missing }, { data: null, error: secondFailure });
    await expect(upsertNotificationPreferences(revocation)).resolves.toMatchObject({
      error: secondFailure,
    });
    expect(mocks.upsert).toHaveBeenCalledTimes(2);
  });

  it("ne réécrit pas pour une autre colonne absente ni pour une autre erreur", async () => {
    for (const failure of [
      { code: "PGRST204", message: "Could not find the 'autre_colonne' column" },
      { code: "PGRST204", message: "Could not find the 'alert_email_revocation_source_x' column" },
      { code: "42501", message: "permission denied for alert_email_revocation_source" },
    ]) {
      answers({ data: null, error: failure });
      await expect(upsertNotificationPreferences(revocation)).resolves.toMatchObject({
        error: failure,
      });
      expect(mocks.upsert).toHaveBeenCalledTimes(1);
    }
  });

  it("la route des réglages note un retrait des alertes « réglages », sans réécrire la source du consentement", async () => {
    mocks.upsert.mockReset();
    mocks.upsert.mockImplementation((patch: Record<string, unknown>) => ({
      select: () => ({ single: async () => ({ data: { ...patch }, error: null }) }),
    }));
    const auth = {
      userId: "user-1",
      isAdmin: false,
      supabase: {
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  alert_email_enabled: true,
                  alert_email_consented_at: "2026-07-06T10:00:00.000Z",
                  consent_source: "alert_creation",
                },
                error: null,
              }),
            }),
          }),
        }),
      },
    };
    await updateNotificationPreferences({
      auth: auth as never,
      input: { alertEmailEnabled: false, consentSource: "alert_creation" },
      now: new Date("2026-07-08T10:00:00.000Z"),
    });
    const patch = mocks.upsert.mock.calls[0][0];
    expect(patch).toMatchObject({
      user_id: "user-1",
      alert_email_enabled: false,
      alert_email_revocation_source: "settings",
    });
    expect(patch).not.toHaveProperty("consent_source");
  });
});

describe("migration 20261226100000_alert_email_consent_server_only.sql", () => {
  const sql = readFileSync(
    "supabase/migrations/20261226100000_alert_email_consent_server_only.sql",
    "utf8",
  );

  it("accepte exactement les voies de retrait que le code écrit", () => {
    const sources = {
      settings: true,
      unsubscribe_link: true,
      email_bounce: true,
      email_complaint: true,
    } satisfies Record<AlertEmailRevocationSource, true>;
    const listed = /alert_email_revocation_source in \(([^)]*)\)/.exec(sql)?.[1] ?? "";
    expect([...listed.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort()).toEqual(
      Object.keys(sources).sort(),
    );
  });
});
