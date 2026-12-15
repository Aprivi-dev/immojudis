import "server-only";
import { z } from "zod";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { PublicApiError } from "@/lib/api-errors";
import {
  marketingEmailsOfferedTo,
  saleRemindersOfferedTo,
  saleResultsOfferedTo,
  weeklyDigestOfferedTo,
} from "@/lib/email-feature-mode";
import { MARKETING_EMAILS_CONSENT_TEXT_VERSION } from "@/lib/marketing-emails-consent";

type NotificationPreferenceRow =
  Database["public"]["Tables"]["user_notification_preferences"]["Row"];
type NotificationPreferenceInsert =
  Database["public"]["Tables"]["user_notification_preferences"]["Insert"];

/**
 * Version du texte de consentement aux rappels d'audience présenté à la personne (case de
 * `SaleRemindersToggle`, ligne « Mon dossier »). Conservée avec la date du consentement
 * (`sale_reminders_consent_text_version`) : à changer à chaque modification de ce texte, pour savoir
 * à quel libellé chaque personne a consenti. Elle est posée ici, côté serveur, jamais par le client.
 */
export const SALE_REMINDERS_CONSENT_TEXT_VERSION = "2026-10-20.2";

/**
 * Versions des textes de consentement du récapitulatif hebdomadaire « Ma semaine »
 * (`WeeklyDigestToggle`) et de l'alerte de résultat (`SaleResultsToggle`), conservées avec la date du
 * consentement. À changer à chaque modification du texte de la case ; posées ici, côté serveur,
 * jamais par le client.
 */
export const WEEKLY_DIGEST_CONSENT_TEXT_VERSION = "2026-10-20.2";
export const SALE_RESULTS_CONSENT_TEXT_VERSION = "2026-10-20.2";

/**
 * Version du texte de consentement aux alertes par email, envoyée à chaque inscription, y compris à la
 * réinscription après un retrait : un nouveau consentement ne reprend jamais la version d'un précédent.
 * Nulle tant que le propriétaire n'a pas choisi les versions (plusieurs libellés de la case coexistent :
 * réglages, création d'alerte, accueil). Posée ici, côté serveur, jamais par le client.
 */
const ALERT_EMAIL_CONSENT_TEXT_VERSION: string | null = null;

/**
 * Voie du retrait du consentement aux alertes par email, notée avec sa date
 * (`alert_email_revocation_source`) : réglages du compte, lien de désinscription d'un email, rebond
 * définitif ou plainte pour indésirable (webhook des emails de compte). La contrainte de la migration
 * 20261226100000 porte la même liste.
 */
export type AlertEmailRevocationSource =
  | "settings"
  | "unsubscribe_link"
  | "email_bounce"
  | "email_complaint";

/** Jour d'envoi du récapitulatif tant que la personne n'a rien choisi : le mardi (ISO 8601 : 2). */
const DEFAULT_WEEKLY_DIGEST_WEEKDAY = 2;

export const WEEKLY_DIGEST_NOT_OFFERED_MESSAGE =
  "Le récapitulatif hebdomadaire n’est pas encore proposé : votre consentement ne peut pas être enregistré pour le moment.";
export const SALE_RESULTS_NOT_OFFERED_MESSAGE =
  "Les alertes de résultat ne sont pas encore proposées : votre consentement ne peut pas être enregistré pour le moment.";

export const MARKETING_EMAILS_NOT_OFFERED_MESSAGE =
  "Les emails de nouveautés et d’offres ne sont pas encore proposés : votre consentement ne peut pas être enregistré pour le moment.";

export const SALE_REMINDERS_NOT_OFFERED_MESSAGE =
  "Les rappels d’audience ne sont pas encore proposés : votre consentement ne peut pas être enregistré pour le moment.";

export const notificationPreferenceUpdateSchema = z
  .object({
    alertEmailEnabled: z.boolean().optional(),
    /** Consentement distinct aux rappels d'audience et avertissements graves. */
    saleRemindersEnabled: z.boolean().optional(),
    /** Consentement distinct au récapitulatif hebdomadaire « Ma semaine ». */
    weeklyDigestEnabled: z.boolean().optional(),
    /** Jour d'envoi du récapitulatif, ISO 8601 : 1 = lundi ... 7 = dimanche (mardi par défaut). */
    weeklyDigestWeekday: z.number().int().min(1).max(7).optional(),
    /** Consentement distinct à l'alerte de résultat ou de remise en vente d'une vente suivie. */
    saleResultsEnabled: z.boolean().optional(),
    /** Consentement distinct aux emails de nouveautés et d'offres d'Immojudis. */
    marketingEmailsEnabled: z.boolean().optional(),
    /**
     * Voie du consentement, choisie par le composant qui l'envoie. La contrainte de la base accepte
     * aussi `import` et `admin` (lignes existantes) : le navigateur ne peut pas les écrire.
     */
    consentSource: z.enum(["settings", "alert_creation"]).default("settings"),
  })
  .refine(
    (value) =>
      value.alertEmailEnabled !== undefined ||
      value.saleRemindersEnabled !== undefined ||
      value.weeklyDigestEnabled !== undefined ||
      value.weeklyDigestWeekday !== undefined ||
      value.saleResultsEnabled !== undefined ||
      value.marketingEmailsEnabled !== undefined,
    { message: "Au moins une préférence est requise." },
  );

export type NotificationPreferenceUpdateInput = z.input<typeof notificationPreferenceUpdateSchema>;
export type NotificationPreferenceUpdatePayload = z.output<
  typeof notificationPreferenceUpdateSchema
>;

export type NotificationPreferences = {
  userId: string;
  alertEmailEnabled: boolean;
  alertEmailConsentedAt: string | null;
  alertEmailRevokedAt: string | null;
  consentSource: NotificationPreferenceRow["consent_source"];
  saleRemindersEnabled: boolean;
  saleRemindersConsentedAt: string | null;
  saleRemindersRevokedAt: string | null;
  weeklyDigestEnabled: boolean;
  weeklyDigestConsentedAt: string | null;
  weeklyDigestRevokedAt: string | null;
  /** 1 = lundi ... 7 = dimanche ; le mardi (2) tant que la personne n'a rien choisi. */
  weeklyDigestWeekday: number;
  saleResultsEnabled: boolean;
  saleResultsConsentedAt: string | null;
  saleResultsRevokedAt: string | null;
  marketingEmailsEnabled: boolean;
  marketingEmailsConsentedAt: string | null;
  marketingEmailsRevokedAt: string | null;
  updatedAt: string | null;
};

export type NotificationPreferencesResponse = {
  preferences: NotificationPreferences;
  /**
   * Les rappels d'audience sont-ils proposés à cette personne ? Faux tant que `SALE_REMINDERS_MODE`
   * vaut `off` (ou `internal` pour un compte qui n'est pas administrateur) : on ne recueille pas
   * de consentement pour un envoi qui n'a pas lieu.
   */
  saleRemindersAvailable: boolean;
  /** Même règle pour le récapitulatif hebdomadaire (`WEEKLY_DIGEST_MODE`). */
  weeklyDigestAvailable: boolean;
  /** Même règle pour l'alerte de résultat (`SALE_RESULTS_MODE`). */
  saleResultsAvailable: boolean;
  /** Même règle pour les emails de nouveautés et d'offres (`MARKETING_EMAILS_MODE`). */
  marketingEmailsAvailable: boolean;
};

function availability(auth: Pick<SupabaseAuthContext, "isAdmin">) {
  return {
    saleRemindersAvailable: saleRemindersOfferedTo({ isAdmin: auth.isAdmin }),
    weeklyDigestAvailable: weeklyDigestOfferedTo({ isAdmin: auth.isAdmin }),
    saleResultsAvailable: saleResultsOfferedTo({ isAdmin: auth.isAdmin }),
    marketingEmailsAvailable: marketingEmailsOfferedTo({ isAdmin: auth.isAdmin }),
  };
}

export async function getNotificationPreferences({
  auth,
}: {
  auth: SupabaseAuthContext;
}): Promise<NotificationPreferencesResponse> {
  const { data, error } = await auth.supabase
    .from("user_notification_preferences")
    .select("*")
    .eq("user_id", auth.userId)
    .maybeSingle();

  if (error) throw error;
  return {
    preferences: rowToPreferences(data, auth.userId),
    ...availability(auth),
  };
}

export async function updateNotificationPreferences({
  auth,
  input,
  now = new Date(),
}: {
  auth: SupabaseAuthContext;
  input: NotificationPreferenceUpdatePayload;
  now?: Date;
}): Promise<NotificationPreferencesResponse> {
  // On ne recueille pas de consentement pour un envoi qui n'a pas lieu (mode `off`, ou `internal`
  // pour une personne qui n'est pas administratrice). Le retrait reste toujours possible.
  if (input.saleRemindersEnabled === true && !saleRemindersOfferedTo({ isAdmin: auth.isAdmin })) {
    throw new PublicApiError(SALE_REMINDERS_NOT_OFFERED_MESSAGE, 409);
  }
  if (input.weeklyDigestEnabled === true && !weeklyDigestOfferedTo({ isAdmin: auth.isAdmin })) {
    throw new PublicApiError(WEEKLY_DIGEST_NOT_OFFERED_MESSAGE, 409);
  }
  if (input.saleResultsEnabled === true && !saleResultsOfferedTo({ isAdmin: auth.isAdmin })) {
    throw new PublicApiError(SALE_RESULTS_NOT_OFFERED_MESSAGE, 409);
  }
  if (
    input.marketingEmailsEnabled === true &&
    !marketingEmailsOfferedTo({ isAdmin: auth.isAdmin })
  ) {
    throw new PublicApiError(MARKETING_EMAILS_NOT_OFFERED_MESSAGE, 409);
  }
  const existing = await getNotificationPreferences({ auth });
  const timestamp = now.toISOString();
  // Seules les préférences envoyées sont écrites: cocher les rappels ne touche pas au consentement
  // aux alertes email, et inversement.
  const patch: NotificationPreferenceInsert = {
    user_id: auth.userId,
    // Alertes par email : la base pose les dates (déclencheur
    // `immojudis_user_notification_preferences_alert_email_consent`, migration 20261226100000) ;
    // celles du patch ne servent que tant que la migration n'est pas appliquée.
    ...(input.alertEmailEnabled !== undefined
      ? buildAlertEmailPreferencePatch({
          current: existing.preferences,
          enabled: input.alertEmailEnabled,
          consentSource: input.consentSource,
          timestamp,
        })
      : {}),
    ...(input.saleRemindersEnabled !== undefined
      ? buildSaleReminderPreferencePatch({
          current: existing.preferences,
          enabled: input.saleRemindersEnabled,
          timestamp,
        })
      : {}),
    // Les dates du consentement et du retrait sont posées par la base (déclencheur
    // `immojudis_user_notification_preferences_reminder_consent`) : celles du patch ci-dessus sont
    // ignorées. Seule la version du texte vient d'ici, et la base ne la garde qu'à la bascule vers
    // « actif » et seulement d'un écrivain `service_role` (ce qu'est cette route, voir plus bas).
    ...(input.saleRemindersEnabled === true
      ? { sale_reminders_consent_text_version: SALE_REMINDERS_CONSENT_TEXT_VERSION }
      : {}),
    // Récapitulatif hebdomadaire et alerte de résultat : même règle. L'état « actif » est écrit tel
    // quel, la base pose les dates de consentement et de retrait ; seule la version du texte vient d'ici.
    ...(input.weeklyDigestEnabled !== undefined
      ? { weekly_digest_enabled: input.weeklyDigestEnabled }
      : {}),
    ...(input.weeklyDigestEnabled === true
      ? { weekly_digest_consent_text_version: WEEKLY_DIGEST_CONSENT_TEXT_VERSION }
      : {}),
    // Le jour choisi n'est pas une preuve : il s'enregistre tel quel (1 à 7, validé par le schéma).
    ...(input.weeklyDigestWeekday !== undefined
      ? { weekly_digest_weekday: input.weeklyDigestWeekday }
      : {}),
    ...(input.saleResultsEnabled !== undefined
      ? { sale_results_enabled: input.saleResultsEnabled }
      : {}),
    ...(input.saleResultsEnabled === true
      ? { sale_results_consent_text_version: SALE_RESULTS_CONSENT_TEXT_VERSION }
      : {}),
    // Emails de nouveautés et d'offres : même règle (déclencheur de la migration 20261210100100).
    ...(input.marketingEmailsEnabled !== undefined
      ? { marketing_emails_enabled: input.marketingEmailsEnabled }
      : {}),
    ...(input.marketingEmailsEnabled === true
      ? { marketing_emails_consent_text_version: MARKETING_EMAILS_CONSENT_TEXT_VERSION }
      : {}),
  };

  // L'écriture se fait avec le rôle de service, après l'authentification de la personne (`user_id` est
  // celui du jeton) : le rôle `authenticated` n'a plus le droit d'écrire les colonnes des consentements
  // aux rappels, à « Ma semaine », à l'alerte de résultat (migration 20261031100400), aux emails de
  // nouveautés et d'offres (migration 20261210100100) et aux alertes par email (migration
  // 20261226100000), et la base n'accepte la version du texte consenti que d'un écrivain
  // `service_role`. Ainsi un compte ne peut pas activer un consentement en appelant PostgREST
  // directement, ni choisir la version du texte. La lecture reste faite avec le rôle de la personne
  // (politique de sa propre ligne).
  const { data, error } = await upsertNotificationPreferences(patch);

  if (error) throw error;
  return {
    preferences: rowToPreferences(data, auth.userId),
    ...availability(auth),
  };
}

/** Colonnes ajoutées par la migration 20261226100000 (repli de `upsertNotificationPreferences`). */
const COLUMNS_ADDED_BY_20261226100000 = [
  "alert_email_revocation_source",
  "alert_email_consent_text_version",
] as const satisfies ReadonlyArray<keyof NotificationPreferenceInsert>;

/**
 * Écrit la ligne de préférences avec le rôle de service (route des réglages, retraits par lien ou par
 * webhook).
 *
 * Repli temporaire : le code se déploie à la fusion, la migration 20261226100000 s'applique ensuite
 * depuis `main`. Entre les deux, PostgREST ne connaît pas les deux colonnes qu'elle ajoute (source du
 * retrait, version du texte) et refuse toute l'écriture (PGRST204, colonne nommée dans le message) :
 * elle est alors refaite une seule fois sans ces colonnes, comme avant la migration, pour que ni
 * l'inscription ni le retrait ne tombent. Toute autre erreur, y compris celle du second essai, remonte.
 * À retirer une fois la migration appliquée en production.
 */
export async function upsertNotificationPreferences(patch: NotificationPreferenceInsert) {
  const write = (row: NotificationPreferenceInsert) =>
    supabaseAdmin
      .from("user_notification_preferences")
      .upsert(row, { onConflict: "user_id" })
      .select("*")
      .single();
  const result = await write(patch);
  const { error } = result;
  const columnNotYetMigrated =
    error?.code === "PGRST204" &&
    COLUMNS_ADDED_BY_20261226100000.some((column) =>
      new RegExp(`\\b${column}\\b`).test(error.message),
    );
  if (!columnNotYetMigrated) return result;
  const withoutNewColumns = { ...patch };
  for (const column of COLUMNS_ADDED_BY_20261226100000) delete withoutNewColumns[column];
  return write(withoutNewColumns);
}

export async function emailAlertConsentEnabled(auth: SupabaseAuthContext): Promise<boolean> {
  const { preferences } = await getNotificationPreferences({ auth });
  return canCreateEmailAlertNotification(preferences);
}

export function canCreateEmailAlertNotification(
  preferences: Pick<NotificationPreferences, "alertEmailEnabled" | "alertEmailConsentedAt">,
): boolean {
  return Boolean(preferences.alertEmailEnabled && preferences.alertEmailConsentedAt);
}

/**
 * Consentement aux alertes par email, même règle que les rappels d'audience : daté à chaque nouvelle
 * activation, y compris après un retrait ; réenregistrer « actif » garde la date en cours. La source du
 * consentement ne s'écrit qu'avec un consentement : un retrait ne la réécrit pas. Un retrait par cette
 * route vient des réglages du compte (cloche des notifications, « Mon compte ») : il est noté comme tel.
 */
export function buildAlertEmailPreferencePatch({
  current,
  enabled,
  consentSource,
  timestamp,
}: {
  current: Pick<
    NotificationPreferences,
    "alertEmailEnabled" | "alertEmailConsentedAt" | "alertEmailRevokedAt"
  >;
  enabled: boolean;
  consentSource: NotificationPreferenceRow["consent_source"];
  timestamp: string;
}): Omit<NotificationPreferenceInsert, "user_id"> {
  if (enabled) {
    return {
      alert_email_enabled: true,
      consent_source: consentSource,
      alert_email_consent_text_version: ALERT_EMAIL_CONSENT_TEXT_VERSION,
      alert_email_consented_at: current.alertEmailEnabled
        ? (current.alertEmailConsentedAt ?? timestamp)
        : timestamp,
      alert_email_revoked_at: null,
    };
  }
  return {
    alert_email_enabled: false,
    alert_email_consented_at: current.alertEmailConsentedAt,
    alert_email_revoked_at: current.alertEmailEnabled ? timestamp : current.alertEmailRevokedAt,
    alert_email_revocation_source: "settings" satisfies AlertEmailRevocationSource,
  };
}

/**
 * Le consentement est daté à chaque nouvelle activation, y compris après un retrait : la preuve
 * porte sur le consentement en cours, pas sur un ancien. Réenregistrer « actif » alors que les
 * rappels le sont déjà garde la date d'origine. La date du retrait est conservée jusqu'au
 * consentement suivant.
 */
export function buildSaleReminderPreferencePatch({
  current,
  enabled,
  timestamp,
}: {
  current: Pick<
    NotificationPreferences,
    "saleRemindersEnabled" | "saleRemindersConsentedAt" | "saleRemindersRevokedAt"
  >;
  enabled: boolean;
  timestamp: string;
}): Pick<
  NotificationPreferenceInsert,
  "sale_reminders_enabled" | "sale_reminders_consented_at" | "sale_reminders_revoked_at"
> {
  return {
    sale_reminders_enabled: enabled,
    sale_reminders_consented_at: enabled
      ? current.saleRemindersEnabled
        ? (current.saleRemindersConsentedAt ?? timestamp)
        : timestamp
      : current.saleRemindersConsentedAt,
    sale_reminders_revoked_at: enabled
      ? null
      : current.saleRemindersEnabled
        ? timestamp
        : current.saleRemindersRevokedAt,
  };
}

function rowToPreferences(
  row: NotificationPreferenceRow | null,
  userId: string,
): NotificationPreferences {
  return {
    userId,
    alertEmailEnabled: row?.alert_email_enabled ?? false,
    alertEmailConsentedAt: row?.alert_email_consented_at ?? null,
    alertEmailRevokedAt: row?.alert_email_revoked_at ?? null,
    consentSource: row?.consent_source ?? "settings",
    saleRemindersEnabled: row?.sale_reminders_enabled ?? false,
    saleRemindersConsentedAt: row?.sale_reminders_consented_at ?? null,
    saleRemindersRevokedAt: row?.sale_reminders_revoked_at ?? null,
    weeklyDigestEnabled: row?.weekly_digest_enabled ?? false,
    weeklyDigestConsentedAt: row?.weekly_digest_consented_at ?? null,
    weeklyDigestRevokedAt: row?.weekly_digest_revoked_at ?? null,
    weeklyDigestWeekday: row?.weekly_digest_weekday ?? DEFAULT_WEEKLY_DIGEST_WEEKDAY,
    saleResultsEnabled: row?.sale_results_enabled ?? false,
    saleResultsConsentedAt: row?.sale_results_consented_at ?? null,
    saleResultsRevokedAt: row?.sale_results_revoked_at ?? null,
    marketingEmailsEnabled: row?.marketing_emails_enabled ?? false,
    marketingEmailsConsentedAt: row?.marketing_emails_consented_at ?? null,
    marketingEmailsRevokedAt: row?.marketing_emails_revoked_at ?? null,
    updatedAt: row?.updated_at ?? null,
  };
}
