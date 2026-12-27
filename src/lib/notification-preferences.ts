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
import { ALERT_EMAIL_CONSENT_TEXT_VERSIONS } from "@/lib/alert-email-consent-texts";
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

/**
 * Consentement aux alertes par email : il porte la version du texte de la case que la personne a
 * acceptée, déclarée par l'écran qui l'affiche (`alert-email-consent-texts.ts`). Seules les versions de
 * cette liste sont acceptées, et un consentement sans version est refusé, comme une voie inconnue.
 * Un retrait n'a pas de version (celle qu'on enverrait est ignorée).
 */
const alertEmailUpdateSchema = z.union([
  z.object({
    alertEmailEnabled: z.literal(true),
    alertEmailConsentTextVersion: z.enum(ALERT_EMAIL_CONSENT_TEXT_VERSIONS),
  }),
  z.object({ alertEmailEnabled: z.literal(false).optional() }),
]);

export const notificationPreferenceUpdateSchema = z
  .object({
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
  .and(alertEmailUpdateSchema)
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

/**
 * Consentements aux envois proposés selon leur mode (`SALE_REMINDERS_MODE`, `WEEKLY_DIGEST_MODE`,
 * `SALE_RESULTS_MODE`, `MARKETING_EMAILS_MODE`), tous sur la même règle. On ne recueille pas de
 * consentement pour un envoi qui n'a pas lieu (mode `off`, ou `internal` pour une personne qui n'est
 * pas administratrice) ; le retrait reste toujours possible. L'état « actif » s'écrit tel quel, avec
 * la version du texte à l'activation ; la base fait le reste (voir `upsertNotificationPreferences`).
 */
const OFFERED_CONSENTS = [
  {
    input: "saleRemindersEnabled",
    available: "saleRemindersAvailable",
    offeredTo: saleRemindersOfferedTo,
    notOfferedMessage: SALE_REMINDERS_NOT_OFFERED_MESSAGE,
    enabledColumn: "sale_reminders_enabled",
    textVersionColumn: "sale_reminders_consent_text_version",
    textVersion: SALE_REMINDERS_CONSENT_TEXT_VERSION,
  },
  {
    input: "weeklyDigestEnabled",
    available: "weeklyDigestAvailable",
    offeredTo: weeklyDigestOfferedTo,
    notOfferedMessage: WEEKLY_DIGEST_NOT_OFFERED_MESSAGE,
    enabledColumn: "weekly_digest_enabled",
    textVersionColumn: "weekly_digest_consent_text_version",
    textVersion: WEEKLY_DIGEST_CONSENT_TEXT_VERSION,
  },
  {
    input: "saleResultsEnabled",
    available: "saleResultsAvailable",
    offeredTo: saleResultsOfferedTo,
    notOfferedMessage: SALE_RESULTS_NOT_OFFERED_MESSAGE,
    enabledColumn: "sale_results_enabled",
    textVersionColumn: "sale_results_consent_text_version",
    textVersion: SALE_RESULTS_CONSENT_TEXT_VERSION,
  },
  {
    input: "marketingEmailsEnabled",
    available: "marketingEmailsAvailable",
    offeredTo: marketingEmailsOfferedTo,
    notOfferedMessage: MARKETING_EMAILS_NOT_OFFERED_MESSAGE,
    enabledColumn: "marketing_emails_enabled",
    textVersionColumn: "marketing_emails_consent_text_version",
    textVersion: MARKETING_EMAILS_CONSENT_TEXT_VERSION,
  },
] as const satisfies ReadonlyArray<{
  input: keyof NotificationPreferenceUpdatePayload;
  available: Exclude<keyof NotificationPreferencesResponse, "preferences">;
  offeredTo: (options: { isAdmin: boolean }) => boolean;
  notOfferedMessage: string;
  enabledColumn: keyof NotificationPreferenceInsert;
  textVersionColumn: keyof NotificationPreferenceInsert;
  textVersion: string;
}>;

type Availability = Omit<NotificationPreferencesResponse, "preferences">;

function availability(auth: Pick<SupabaseAuthContext, "isAdmin">): Availability {
  return Object.fromEntries(
    OFFERED_CONSENTS.map((consent) => [
      consent.available,
      consent.offeredTo({ isAdmin: auth.isAdmin }),
    ]),
  ) as Availability;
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
}: {
  auth: SupabaseAuthContext;
  input: NotificationPreferenceUpdatePayload;
}): Promise<NotificationPreferencesResponse> {
  for (const consent of OFFERED_CONSENTS) {
    if (input[consent.input] === true && !consent.offeredTo({ isAdmin: auth.isAdmin })) {
      throw new PublicApiError(consent.notOfferedMessage, 409);
    }
  }
  // Seules les préférences envoyées sont écrites: cocher les rappels ne touche pas au consentement
  // aux alertes email, et inversement.
  const patch: NotificationPreferenceInsert = {
    user_id: auth.userId,
    ...buildAlertEmailPreferencePatch(input),
    // Le jour choisi n'est pas une preuve : il s'enregistre tel quel (1 à 7, validé par le schéma).
    ...(input.weeklyDigestWeekday !== undefined
      ? { weekly_digest_weekday: input.weeklyDigestWeekday }
      : {}),
  };
  for (const consent of OFFERED_CONSENTS) {
    const enabled = input[consent.input];
    if (enabled === undefined) continue;
    patch[consent.enabledColumn] = enabled;
    if (enabled) patch[consent.textVersionColumn] = consent.textVersion;
  }

  // Écrite avec le rôle de service, après l'authentification de la personne : `user_id` est celui du
  // jeton (voir `upsertNotificationPreferences`). La réponse est la ligne écrite.
  const row = await upsertNotificationPreferences(patch);
  return {
    preferences: rowToPreferences(row, auth.userId),
    ...availability(auth),
  };
}

/**
 * Seul écrivain de la ligne de préférences, avec le rôle de service (route des réglages, retraits par
 * lien ou par webhook). Rend la ligne écrite ; toute erreur remonte.
 *
 * Ce que la base fait de chaque écriture :
 * - elle pose elle-même les dates de consentement et de retrait, et ignore celles qu'on lui enverrait
 *   (déclencheurs : rappels d'audience 20261029130000, « Ma semaine » et alerte de résultat
 *   20261030120000, revus en 20261031100400 ; nouveautés et offres 20261210100100 ; alertes par
 *   email 20261226100000) ;
 * - elle ne garde la version du texte consenti, et la voie du retrait des alertes par email, que d'un
 *   écrivain `service_role`, et la version seulement à la bascule vers « actif » ;
 * - le rôle `authenticated` ne peut plus écrire les colonnes des consentements (migrations
 *   20261031100400, 20261210100100 et 20261226100000) : un compte ne peut ni activer un consentement
 *   en appelant PostgREST directement, ni choisir la version du texte.
 */
export async function upsertNotificationPreferences(
  patch: NotificationPreferenceInsert,
): Promise<NotificationPreferenceRow> {
  const { data, error } = await supabaseAdmin
    .from("user_notification_preferences")
    .upsert(patch, { onConflict: "user_id" })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function emailAlertConsentEnabled(auth: SupabaseAuthContext): Promise<boolean> {
  return (await emailAlertConsentDate(auth)) !== null;
}

/** Date de l'accord en cours aux alertes par email, `null` sans accord. */
export async function emailAlertConsentDate(auth: SupabaseAuthContext): Promise<string | null> {
  const { preferences } = await getNotificationPreferences({ auth });
  return canCreateEmailAlertNotification(preferences) ? preferences.alertEmailConsentedAt : null;
}

export function canCreateEmailAlertNotification(
  preferences: Pick<NotificationPreferences, "alertEmailEnabled" | "alertEmailConsentedAt">,
): boolean {
  return Boolean(preferences.alertEmailEnabled && preferences.alertEmailConsentedAt);
}

/**
 * Consentement aux alertes par email, rien quand la demande n'y touche pas. Les dates du consentement
 * et du retrait sont posées par la base (voir `upsertNotificationPreferences`) : elles ne s'envoient
 * pas. La source du consentement et la version du texte accepté ne s'écrivent qu'avec un
 * consentement : un retrait ne les réécrit pas. La version est envoyée à chaque inscription, y
 * compris à la réinscription après un retrait : un nouveau consentement ne reprend jamais la version
 * d'un précédent. Un retrait par cette route vient des réglages du compte (cloche des notifications,
 * « Mon compte ») : il est noté comme tel.
 */
export function buildAlertEmailPreferencePatch(
  input: NotificationPreferenceUpdatePayload,
): Omit<NotificationPreferenceInsert, "user_id"> {
  if (input.alertEmailEnabled === undefined) return {};
  if (input.alertEmailEnabled) {
    return {
      alert_email_enabled: true,
      consent_source: input.consentSource,
      alert_email_consent_text_version: input.alertEmailConsentTextVersion,
    };
  }
  return {
    alert_email_enabled: false,
    alert_email_revocation_source: "settings" satisfies AlertEmailRevocationSource,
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
