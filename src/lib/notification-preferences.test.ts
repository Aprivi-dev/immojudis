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
  canCreateEmailAlertNotification,
  notificationPreferenceUpdateSchema,
  SALE_REMINDERS_CONSENT_TEXT_VERSION,
  SALE_REMINDERS_NOT_OFFERED_MESSAGE,
  SALE_RESULTS_CONSENT_TEXT_VERSION,
  WEEKLY_DIGEST_CONSENT_TEXT_VERSION,
  updateNotificationPreferences,
  upsertNotificationPreferences,
} from "@/lib/notification-preferences";
import { MARKETING_EMAILS_CONSENT_TEXT_VERSION } from "@/lib/marketing-emails-consent";
import { ALERT_EMAIL_CONSENT_TEXT_VERSIONS } from "@/lib/alert-email-consent-texts";
import { SECTOR_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/sector-alert";
import { SETTINGS_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/settings";

/** Une version connue de la case des alertes par email (réglages, compte gratuit). */
const ALERT_TEXT_VERSION = SETTINGS_ALERT_EMAIL_CONSENT_TEXTS.weekly.version;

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
        alertEmailConsentTextVersion: ALERT_TEXT_VERSION,
      }),
    ).toEqual({
      alertEmailEnabled: true,
      alertEmailConsentTextVersion: ALERT_TEXT_VERSION,
      consentSource: "settings",
    });
  });

  it("accepte chaque version des textes de la case des alertes, et seulement elles", () => {
    for (const version of ALERT_EMAIL_CONSENT_TEXT_VERSIONS) {
      expect(
        notificationPreferenceUpdateSchema.safeParse({
          alertEmailEnabled: true,
          alertEmailConsentTextVersion: version,
        }).success,
      ).toBe(true);
    }
    // Un consentement sans version, ou avec une version inconnue, est refusé : rien n'est écrit sans
    // savoir à quel texte la personne a consenti.
    for (const alertEmailConsentTextVersion of [
      undefined,
      null,
      "",
      "2026-10-20.2",
      "2026-12-15.99",
      1,
    ]) {
      expect(
        notificationPreferenceUpdateSchema.safeParse({
          alertEmailEnabled: true,
          alertEmailConsentTextVersion,
        }).success,
      ).toBe(false);
    }
    // Un retrait n'a pas de version : celle qu'on enverrait est ignorée.
    expect(
      notificationPreferenceUpdateSchema.parse({
        alertEmailEnabled: false,
        alertEmailConsentTextVersion: ALERT_TEXT_VERSION,
      }),
    ).toEqual({ alertEmailEnabled: false, consentSource: "settings" });
  });

  it("n'envoie ni la date du consentement ni celle du retrait aux alertes : la base les pose", () => {
    // La source du consentement et la version du texte accepté s'écrivent avec lui, à chaque
    // inscription : une réinscription ne reprend pas la version d'avant.
    expect(
      buildAlertEmailPreferencePatch({
        alertEmailEnabled: true,
        alertEmailConsentTextVersion: SECTOR_ALERT_EMAIL_CONSENT_TEXTS.daily.version,
        consentSource: "alert_creation",
      }),
    ).toEqual({
      alert_email_enabled: true,
      consent_source: "alert_creation",
      alert_email_consent_text_version: SECTOR_ALERT_EMAIL_CONSENT_TEXTS.daily.version,
    });
    // Un retrait est noté « réglages » et ne réécrit ni la source du consentement ni sa version.
    expect(
      buildAlertEmailPreferencePatch({ alertEmailEnabled: false, consentSource: "settings" }),
    ).toEqual({
      alert_email_enabled: false,
      alert_email_revocation_source: "settings",
    });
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

describe("rappels d'audience : activation seulement quand l'envoi est proposé", () => {
  afterEach(() => vi.unstubAllEnvs());

  function fakeAuth(isAdmin: boolean) {
    const upsert = mocks.upsert;
    upsert.mockReset();
    upsert.mockImplementation((patch: Record<string, unknown>) => ({
      select: () => ({ single: async () => ({ data: { ...patch }, error: null }) }),
    }));
    // Une écriture avec le rôle de la personne serait refusée par la base : elle ne doit pas avoir lieu.
    const userUpsert = vi.fn();
    const auth = { userId: "user-1", isAdmin, supabase: { from: () => ({ upsert: userUpsert }) } };
    return { auth: auth as never, upsert, userUpsert };
  }

  const activate = { saleRemindersEnabled: true, consentSource: "settings" as const };

  it.each([
    ["sans variable (off)", undefined, false],
    ["off", "off", true],
    ["internal pour un compte qui n'est pas administrateur", "internal", false],
  ])("refuse l'activation : %s", async (_label, mode, isAdmin) => {
    if (mode) vi.stubEnv("SALE_REMINDERS_MODE", mode);
    const { auth, upsert } = fakeAuth(isAdmin);
    await expect(updateNotificationPreferences({ auth, input: activate })).rejects.toMatchObject({
      status: 409,
      message: SALE_REMINDERS_NOT_OFFERED_MESSAGE,
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("accepte l'activation en mode internal pour un administrateur et en mode on", async () => {
    vi.stubEnv("SALE_REMINDERS_MODE", "internal");
    const admin = fakeAuth(true);
    await updateNotificationPreferences({ auth: admin.auth, input: activate });
    expect(admin.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ sale_reminders_enabled: true }),
      { onConflict: "user_id" },
    );

    vi.stubEnv("SALE_REMINDERS_MODE", "on");
    const user = fakeAuth(false);
    await updateNotificationPreferences({ auth: user.auth, input: activate });
    expect(user.upsert).toHaveBeenCalledTimes(1);
  });

  it("écrit avec le rôle de service, jamais avec celui de la personne (consentements, version du texte)", async () => {
    vi.stubEnv("SALE_REMINDERS_MODE", "on");
    const { auth, upsert, userUpsert } = fakeAuth(false);
    await updateNotificationPreferences({ auth, input: activate });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0]).toMatchObject({ user_id: "user-1" });
    expect(userUpsert).not.toHaveBeenCalled();

    // Même les alertes par email passent par la route, avec l'identifiant du jeton.
    const alerts = fakeAuth(false);
    await updateNotificationPreferences({
      auth: alerts.auth,
      input: {
        alertEmailEnabled: true,
        alertEmailConsentTextVersion: ALERT_TEXT_VERSION,
        consentSource: "settings",
      },
    });
    expect(alerts.upsert.mock.calls[0][0]).toMatchObject({ user_id: "user-1" });
    expect(alerts.userUpsert).not.toHaveBeenCalled();
  });

  it("renseigne côté serveur la version du texte consenti, seulement à l'activation", async () => {
    vi.stubEnv("SALE_REMINDERS_MODE", "on");
    const enabling = fakeAuth(false);
    await updateNotificationPreferences({ auth: enabling.auth, input: activate });
    expect(enabling.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        sale_reminders_consent_text_version: SALE_REMINDERS_CONSENT_TEXT_VERSION,
      }),
      { onConflict: "user_id" },
    );

    const revoking = fakeAuth(false);
    await updateNotificationPreferences({
      auth: revoking.auth,
      input: { saleRemindersEnabled: false, consentSource: "settings" },
    });
    expect(revoking.upsert.mock.calls[0][0]).not.toHaveProperty(
      "sale_reminders_consent_text_version",
    );

    // Une mise à jour des seules alertes ne touche pas à la version du texte des rappels.
    const alertsOnly = fakeAuth(false);
    await updateNotificationPreferences({
      auth: alertsOnly.auth,
      input: {
        alertEmailEnabled: true,
        alertEmailConsentTextVersion: ALERT_TEXT_VERSION,
        consentSource: "settings",
      },
    });
    expect(alertsOnly.upsert.mock.calls[0][0]).not.toHaveProperty(
      "sale_reminders_consent_text_version",
    );
  });

  it("permet toujours de retirer le consentement, même quand l'envoi est fermé", async () => {
    const { auth, upsert } = fakeAuth(false);
    await updateNotificationPreferences({
      auth,
      input: { saleRemindersEnabled: false, consentSource: "settings" },
    });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ sale_reminders_enabled: false }),
      { onConflict: "user_id" },
    );
  });

  it("n'envoie aucune date de consentement ni de retrait : la base les pose (déclencheurs)", async () => {
    vi.stubEnv("SALE_REMINDERS_MODE", "on");
    for (const input of [
      {
        saleRemindersEnabled: true,
        alertEmailEnabled: true as const,
        alertEmailConsentTextVersion: ALERT_TEXT_VERSION,
      },
      { saleRemindersEnabled: false, alertEmailEnabled: false as const },
    ]) {
      const { auth, upsert } = fakeAuth(false);
      await updateNotificationPreferences({ auth, input: { ...input, consentSource: "settings" } });
      const sentDates = Object.keys(upsert.mock.calls[0][0]).filter(
        (column) => column.endsWith("_consented_at") || column.endsWith("_revoked_at"),
      );
      expect(sentDates).toEqual([]);
    }
  });

  it.each([
    [
      { saleRemindersEnabled: true },
      {
        sale_reminders_enabled: true,
        sale_reminders_consent_text_version: SALE_REMINDERS_CONSENT_TEXT_VERSION,
      },
    ],
    [{ saleRemindersEnabled: false }, { sale_reminders_enabled: false }],
    [
      { weeklyDigestEnabled: true },
      {
        weekly_digest_enabled: true,
        weekly_digest_consent_text_version: WEEKLY_DIGEST_CONSENT_TEXT_VERSION,
      },
    ],
    [{ weeklyDigestEnabled: false }, { weekly_digest_enabled: false }],
    [
      { saleResultsEnabled: true },
      {
        sale_results_enabled: true,
        sale_results_consent_text_version: SALE_RESULTS_CONSENT_TEXT_VERSION,
      },
    ],
    [{ saleResultsEnabled: false }, { sale_results_enabled: false }],
    [
      { marketingEmailsEnabled: true },
      {
        marketing_emails_enabled: true,
        marketing_emails_consent_text_version: MARKETING_EMAILS_CONSENT_TEXT_VERSION,
      },
    ],
    [{ marketingEmailsEnabled: false }, { marketing_emails_enabled: false }],
    [
      { alertEmailEnabled: true as const, alertEmailConsentTextVersion: ALERT_TEXT_VERSION },
      {
        alert_email_enabled: true,
        consent_source: "settings",
        alert_email_consent_text_version: ALERT_TEXT_VERSION,
      },
    ],
    [
      { alertEmailEnabled: false as const },
      { alert_email_enabled: false, alert_email_revocation_source: "settings" },
    ],
  ])(
    "n'écrit que le consentement changé %o : ni autre consentement ni date",
    async (change, columns) => {
      for (const mode of [
        "SALE_REMINDERS_MODE",
        "WEEKLY_DIGEST_MODE",
        "SALE_RESULTS_MODE",
        "MARKETING_EMAILS_MODE",
      ]) {
        vi.stubEnv(mode, "on");
      }
      const { auth, upsert } = fakeAuth(false);
      await updateNotificationPreferences({
        auth,
        input: { ...change, consentSource: "settings" },
      });
      expect(upsert.mock.calls[0][0]).toEqual({ user_id: "user-1", ...columns });
    },
  );
});

describe("écriture des préférences avec le rôle de service", () => {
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

  it("écrit la ligne en une fois et la rend", async () => {
    answers({ data: revocation, error: null });
    await expect(upsertNotificationPreferences(revocation)).resolves.toEqual(revocation);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledWith(revocation, { onConflict: "user_id" });
  });

  it("lève toute erreur, sans réécrire, même une colonne inconnue de PostgREST", async () => {
    for (const failure of [
      { code: "PGRST204", message: "Could not find the 'alert_email_revocation_source' column" },
      { code: "42501", message: "permission denied for alert_email_revocation_source" },
    ]) {
      answers({ data: null, error: failure }, { data: revocation, error: null });
      await expect(upsertNotificationPreferences(revocation)).rejects.toBe(failure);
      expect(mocks.upsert).toHaveBeenCalledTimes(1);
    }
  });

  it("la route des réglages note un retrait des alertes « réglages », sans réécrire la source du consentement", async () => {
    mocks.upsert.mockReset();
    mocks.upsert.mockImplementation((patch: Record<string, unknown>) => ({
      select: () => ({ single: async () => ({ data: { ...patch }, error: null }) }),
    }));
    await updateNotificationPreferences({
      auth: { userId: "user-1", isAdmin: false } as never,
      input: { alertEmailEnabled: false, consentSource: "alert_creation" },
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
