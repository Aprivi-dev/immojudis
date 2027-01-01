import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";
import {
  AUTOPILOT_MANUAL_RUN_MARK,
  AUTOPILOT_RECIPIENT_TYPES,
  AUTOPILOT_SILENT_AFTER_MINUTES,
  autopilotRecipientType,
  autopilotSilence,
  parseAutopilotStats,
  sharedStructureCounts,
  type AutopilotMode,
  type AutopilotSettings,
  type AutopilotSharedSend,
  type AutopilotSilenceState,
  type AutopilotStats,
  type SharedStructureCounts,
} from "@/lib/information-agent/autopilot-rules";
import { isInformationAgentAddressSearchEnabled } from "@/lib/information-agent/address-search";
import { nextWorkingDayOpening } from "@/lib/information-agent/paris-time";

/**
 * Accès aux réglages, au journal et aux compteurs du pilote automatique (tables et RPC de la migration
 * 20261110230000). Le journal ne reçoit JAMAIS d'adresse : identifiants de vente, codes de motifs, nombres.
 */
export async function loadAutopilotSettings(): Promise<AutopilotSettings> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_autopilot_settings")
    .select("*")
    .eq("singleton", true)
    .maybeSingle();
  if (error) throw error;
  // Ligne absente (migration en retard) : le pilote reste éteint.
  const mode: AutopilotMode =
    data?.mode === "simulation" || data?.mode === "live" ? data.mode : "off";
  return {
    mode,
    actingAdminId: data?.acting_admin_id ?? null,
    capTotalOverride: data?.cap_total_override ?? null,
    allowLicitorDecoded: data?.allow_licitor_decoded ?? false,
    // Recherche coupée dans l'environnement : le réglage est sans effet, l'aperçu refuserait ces adresses.
    allowSearchedAddresses:
      (data?.allow_searched_addresses ?? false) && isInformationAgentAddressSearchEnabled(),
    recipientTypes: AUTOPILOT_RECIPIENT_TYPES.filter(
      // Ligne ou colonne absente (migration en retard) : l'avocat poursuivant seul.
      (type) => type === "lawyer" || data?.autopilot_recipient_types?.includes(type),
    ),
    liveAllowed: data?.live_allowed ?? false,
    art14RuleEnabled: data?.art14_rule_enabled ?? true,
    art14MaxAgeDays: data?.art14_max_age_days ?? 30,
    aipdAttestedAt: data?.aipd_attested_at ?? null,
    aipdVersion: data?.aipd_version ?? null,
    simulationStartedAt: data?.simulation_started_at ?? null,
    pausedUntil: data?.paused_until ?? null,
    technicalPauseReason: data?.technical_pause_reason ?? null,
    autoStoppedAt: data?.auto_stopped_at ?? null,
    autoStopReason: data?.auto_stop_reason ?? null,
  };
}

export async function loadAutopilotStats(now = new Date()): Promise<AutopilotStats> {
  const { data, error } = await supabaseAdmin.rpc("information_agent_autopilot_stats", {
    p_now: now.toISOString(),
  });
  if (error) throw error;
  return { ...parseAutopilotStats(data), ...(await loadSharedStructureCounts(now)) };
}

/**
 * Missions lues au plus sur 8 jours (plafond dur du pilote : 60 par jour, soit 480 au plus, manuels en sus).
 * Au-delà, le compte par structure serait incomplet.
 */
const SHARED_SENDS_LIMIT = 1000;

/**
 * Envois des 8 derniers jours, que `sharedStructureCounts` compte par structure sur un domaine partagé
 * (`notaires.fr`, `gouv.fr`) ou grand public, par tribunal (greffes) et par type de destinataire. LECTURE SEULE.
 *
 * RÈGLE COPIÉE : la définition d'un envoi compté est celle de la table `sent` de la fonction SQL
 * `public.information_agent_autopilot_stats` (migration
 * `supabase/migrations/20261110230000_information_agent_autopilot.sql`) : mission approuvée depuis moins de
 * 8 jours, de statut `sending`, `sent`, `replied`, `review` ou `completed`, ou `failed` avec
 * `metadata.send_outcome = 'unverified'`. Les deux doivent changer ensemble.
 *
 * Une erreur de lecture est propagée (un plafond illisible ne vaut jamais autorisation). Un compte tronqué
 * n'est pas une erreur : il est rendu incomplet (`sharedStructureCountsComplete: false`), le pilote n'écrit
 * alors à aucune adresse d'un domaine partagé ni à un autre destinataire qu'un avocat, et l'écran d'administration l'affiche au lieu d'échouer.
 */
async function loadSharedStructureCounts(now: Date): Promise<SharedStructureCounts> {
  // Seuls les champs utiles de `metadata` sont lus (jamais l'inventaire ni le reste du brouillon).
  const { data, error } = await supabaseAdmin
    .from("information_agent_missions")
    .select(
      "recipient_email,recipient_kind,approved_at,status,question_audience:metadata->>question_audience,send_outcome:metadata->>send_outcome,address_origin:metadata->>address_origin,court_code:metadata->court_registry_fallback->>court_code,office_code:metadata->contact_identity->>office_code,selected_email:metadata->contact_discovery->>selected_email",
    )
    .gte("approved_at", new Date(now.getTime() - 8 * 86_400_000).toISOString())
    .in("status", ["sending", "sent", "replied", "review", "completed", "failed"])
    .limit(SHARED_SENDS_LIMIT);
  if (error) throw error;
  if (!data) throw new Error("Shared-structure send counter read returned no data");
  if (data.length >= SHARED_SENDS_LIMIT) {
    return {
      todayBySharedStructure: {},
      weekBySharedStructure: {},
      todayByRecipientType: {},
      sharedStructureCountsComplete: false,
    };
  }
  const sends: AutopilotSharedSend[] = [];
  for (const row of data as unknown as SharedSendRow[]) {
    if (row.status === "failed" && row.send_outcome !== "unverified") continue;
    if (!row.approved_at || typeof row.recipient_email !== "string") continue;
    // Le code d'office du brouillon ne vaut que si l'adresse est restée celle que le brouillon a choisie.
    const sameAddress =
      typeof row.selected_email === "string" &&
      row.selected_email.trim().toLowerCase() === row.recipient_email.trim().toLowerCase();
    sends.push({
      recipientEmail: row.recipient_email,
      officeCode: sameAddress && typeof row.office_code === "string" ? row.office_code : null,
      courtRegistryCode: row.court_code,
      approvedAt: row.approved_at,
      recipientType: autopilotRecipientType({
        recipientKind: row.recipient_kind,
        questionAudience: row.question_audience,
        recipientOrigin: row.address_origin,
      }),
    });
  }
  return sharedStructureCounts(sends, now);
}

type SharedSendRow = {
  recipient_email: string;
  recipient_kind: string;
  question_audience: string | null;
  address_origin: string | null;
  court_code: string | null;
  approved_at: string | null;
  status: string;
  send_outcome: string | null;
  office_code: string | null;
  selected_email: string | null;
};

/** Clés admises dans le journal (liste blanche) : codes, nombres et identifiants de vente, jamais autre chose. */
const EVENT_DETAIL_KEYS = new Set([
  "code",
  "mode",
  "failed",
  "saleId",
  "missionId",
  "caseId",
  "status",
  "blockers",
  "source",
  "fromAutopilot",
  "identities",
  "actorId",
  "reason",
  "examined",
  "prepared",
  "would_send",
  "sent",
  // Marque d'un passage lancé à la main (`AUTOPILOT_MANUAL_RUN_MARK`, avec `actorId` et `reason`).
  "manual",
  // Passage à la demande arrêté par sa borne de temps.
  "stopped_by_time_budget",
  // Empreintes des sites qui ont refusé la lecture (`autopilot-address-search.ts`).
  "refusedSites",
]);

/** Longueur maximale d'une chaîne des `details` du journal (motif d'un passage à la demande compris). */
export const AUTOPILOT_EVENT_TEXT_MAX = 200;

/** Filtre `details` : liste blanche de clés, « @ » neutralisé dans toute chaîne (aucune adresse dans une erreur de contrainte). */
export function sanitizeAutopilotEventDetails(
  details: Record<string, string | number | boolean | null | string[]>,
): Record<string, string | number | boolean | null | string[]> {
  const clean = (value: string) => value.replaceAll("@", "(at)").slice(0, AUTOPILOT_EVENT_TEXT_MAX);
  return Object.fromEntries(
    Object.entries(details)
      .filter(
        ([key]) =>
          EVENT_DETAIL_KEYS.has(key) || key.startsWith("skip_") || key.startsWith("error_"),
      )
      .map(([key, value]) => [
        key,
        typeof value === "string" ? clean(value) : Array.isArray(value) ? value.map(clean) : value,
      ]),
  );
}

export async function recordAutopilotEvent(
  kind:
    | "run"
    | "skip"
    | "would_send"
    | "sent"
    | "send_error"
    | "wrong_recipient"
    | "address_search",
  runId: string | null,
  details: Record<string, string | number | boolean | null | string[]>,
): Promise<void> {
  const { error } = await supabaseAdmin.rpc("record_information_agent_autopilot_event", {
    p_kind: kind,
    p_run_id: runId ?? undefined,
    p_details: sanitizeAutopilotEventDetails(details),
  });
  if (error) throw error;
}

/**
 * Interruption du pilote. La base choisit selon la cause (`halt_information_agent_autopilot`) : arrêt complet (mode
 * « off », alerte critique), ou pause technique jusqu'à l'ouverture du prochain jour ouvré. Avec `pauseHours`, pause
 * simple, sans vérification à la reprise.
 */
export async function recordAutopilotAutoStop(
  code: string,
  details: Record<string, string | number | boolean | null>,
  pauseHours?: number,
): Promise<void> {
  const { error } =
    pauseHours === undefined
      ? await supabaseAdmin.rpc("halt_information_agent_autopilot", {
          p_reason: code,
          p_details: details,
          p_resume_at: nextWorkingDayOpening(new Date()).toISOString(),
        })
      : await supabaseAdmin.rpc("record_information_agent_autopilot_auto_stop", {
          p_reason: code,
          p_details: details,
          p_pause_hours: pauseHours,
        });
  if (error) throw error;
}

/**
 * Ouvre ou referme l'avertissement `information_agent.autopilot.warning.<code>` ; `details` va dans son e-mail, sauf
 * la clé réservée aux identifiants (`OPERATIONAL_ALERT_IDENTIFIERS_KEY`), jamais notifiée.
 */
export async function syncAutopilotWarning(
  code: string,
  active: boolean,
  details?: Record<string, string | number | null | Record<string, string | null>>,
): Promise<void> {
  const { error } = await supabaseAdmin.rpc("sync_information_agent_autopilot_warning", {
    p_code: code,
    p_active: active,
    p_details: details,
  });
  if (error) throw error;
}

/** Clés (identité, adresse : parmi celles données) exclues du pilote. Une lecture impossible est propagée. */
export async function loadExcludedIdentityKeys(keys: readonly string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const { data, error } = await supabaseAdmin
    .from("information_agent_autopilot_exclusions")
    .select("identity_key")
    .in("identity_key", [...keys]);
  if (error) throw error;
  return new Set((data ?? []).map((row) => row.identity_key));
}

export type PendingSimulatedDrafts = {
  /** Brouillons lus (au plus `limit`), du plus récent au plus ancien. */
  rows: Array<{
    id: string;
    user_id: string;
    sale_id: string | null;
    created_at: string;
    sale_snapshot: Json;
    question_keys: string[];
    metadata: Json;
  }>;
  /** Nombre total de brouillons simulés en attente (dans les ventes demandées, si `saleIds` est donné). */
  total: number;
};

/**
 * Brouillons simulés en attente de validation (« Prêtes à valider ») : brouillon (`draft`) du pilote
 * (`metadata.trigger = autopilot`) marqué `autopilot_simulated` par `mark_information_agent_autopilot_simulated`.
 * Seule définition, partagée par le plafond du passage, la sélection (vente déjà simulée) et l'écran. Une lecture
 * impossible est propagée.
 */
export async function loadPendingSimulatedDrafts({
  saleIds,
  limit,
}: {
  saleIds?: readonly string[];
  limit: number;
}): Promise<PendingSimulatedDrafts> {
  let query = supabaseAdmin
    .from("information_agent_missions")
    .select("id,user_id,sale_id,created_at,sale_snapshot,question_keys,metadata", {
      count: "exact",
    })
    .eq("status", "draft")
    .eq("metadata->>trigger", "autopilot")
    .eq("metadata->>autopilot_simulated", "true");
  if (saleIds) query = query.in("sale_id", [...saleIds]);
  const { data, error, count } = await query.order("created_at", { ascending: false }).limit(limit);
  if (error) throw error;
  if (count == null) throw new Error("Pending simulated drafts count missing");
  return { rows: data ?? [], total: count };
}

/**
 * Date du dernier passage PLANIFIÉ journalisé (évènement `run` sans la marque d'un passage lancé à la main), nulle
 * s'il n'y en a jamais eu. Un clic dans l'administration ne masque pas une tâche planifiée qui ne tourne plus.
 */
export async function loadLastAutopilotRunAt(): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_autopilot_events")
    .select("at")
    .eq("kind", "run")
    .not("details", "cs", JSON.stringify(AUTOPILOT_MANUAL_RUN_MARK))
    .order("at", { ascending: false })
    .limit(1);
  if (error) throw error;
  return data?.[0]?.at ?? null;
}

/** Dernier passage PLANIFIÉ qui a examiné la file, avec son journal ; un passage refusé en tête n'écrit pas `examined`. */
export async function loadLastWorkingAutopilotRun(): Promise<{
  at: string;
  details: unknown;
} | null> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_autopilot_events")
    .select("at,details")
    .eq("kind", "run")
    .not("details", "cs", JSON.stringify(AUTOPILOT_MANUAL_RUN_MARK))
    .not("details->examined", "is", null)
    .order("at", { ascending: false })
    .limit(1);
  if (error) throw error;
  return data?.[0] ?? null;
}

export type AutopilotSilence = {
  state: AutopilotSilenceState;
  lastScheduledRunAt: string | null;
};

/**
 * Alerte `information_agent.autopilot.silent` (pilote muet), évaluée par la santé opérationnelle
 * (`evaluateOperationalHealth`) : règle `autopilotSilence`, avec le même dernier passage planifié que la ligne
 * « Dernier passage planifié » (`loadLastAutopilotRunAt`). Plage fermée (`unknown`), rien n'est écrit : l'alerte ne se
 * referme qu'après un passage planifié, pilote éteint, arrêté ou en pause (la base ne la résout qu'après deux heures
 * calmes, comme toute alerte d'exploitation). Une lecture ou une écriture impossible est propagée : la santé
 * opérationnelle échoue et l'alerte garde son état.
 */
export async function evaluateAutopilotSilence(now: Date): Promise<AutopilotSilence> {
  const [settings, lastScheduledRunAt] = await Promise.all([
    loadAutopilotSettings(),
    loadLastAutopilotRunAt(),
  ]);
  const state = autopilotSilence(settings, lastScheduledRunAt, now);
  if (state !== "unknown") {
    const { error } = await supabaseAdmin.rpc("sync_information_agent_autopilot_silent_alert", {
      p_active: state === "silent",
      p_details: {
        mode: settings.mode,
        last_scheduled_run_at: lastScheduledRunAt,
        silent_after_minutes: AUTOPILOT_SILENT_AFTER_MINUTES,
        runbook: "docs/runbooks/information-agent.md, section « Si aucun passage n’a lieu »",
      },
    });
    if (error) throw error;
  }
  return { state, lastScheduledRunAt };
}

export type AutopilotEventRow = {
  id: string;
  at: string;
  kind: string;
  action: string | null;
  reason: string | null;
  details: unknown;
};

/**
 * Heure du dernier passage lancé à la main (`run` journalisé avec `AUTOPILOT_MANUAL_RUN_MARK`) depuis `since`, ou
 * null. Une lecture impossible est propagée (jamais un passage de plus).
 */
export async function lastOnDemandAutopilotRunAt(since: Date): Promise<Date | null> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_autopilot_events")
    .select("at")
    .eq("kind", "run")
    .contains("details", AUTOPILOT_MANUAL_RUN_MARK)
    .gte("at", since.toISOString())
    .order("at", { ascending: false })
    .limit(1);
  if (error) throw error;
  const at = data?.[0]?.at;
  return at ? new Date(at) : null;
}

/** Évènements `would_send` lus au plus pour une journée (5 par passage, 27 passages planifiés, plus les manuels). */
const WOULD_SEND_READ_LIMIT = 1_000;

/**
 * Un envoi simulé d'un passage PLANIFIÉ a-t-il été journalisé depuis `since` ? Même définition que le compte des
 * jours effectifs (`clean_simulation_days` de `information_agent_autopilot_stats`, migration 20261209100100) :
 * évènement `would_send` dont le `run_id` n'a aucune trace `run` marquée `AUTOPILOT_MANUAL_RUN_MARK` ; un
 * `run_id` absent compte comme planifié. RÈGLE LIÉE : les deux définitions changent ensemble. Lecture tronquée :
 * vrai, par prudence (la rotation n'a alors pas lieu). Une lecture impossible est propagée.
 */
export async function scheduledWouldSendSince(since: Date): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_autopilot_events")
    .select("run_id")
    .eq("kind", "would_send")
    .gte("at", since.toISOString())
    .limit(WOULD_SEND_READ_LIMIT);
  if (error) throw error;
  const rows = data ?? [];
  if (rows.length >= WOULD_SEND_READ_LIMIT) return true;
  if (rows.some((row) => row.run_id == null)) return true;
  const runIds = [...new Set(rows.map((row) => row.run_id as string))];
  if (!runIds.length) return false;
  const { data: manual, error: manualError } = await supabaseAdmin
    .from("information_agent_autopilot_events")
    .select("run_id")
    .eq("kind", "run")
    .contains("details", AUTOPILOT_MANUAL_RUN_MARK)
    .in("run_id", runIds)
    .limit(runIds.length * 2);
  if (manualError) throw manualError;
  const manualRunIds = new Set((manual ?? []).map((row) => row.run_id));
  return runIds.some((runId) => !manualRunIds.has(runId));
}

export async function loadRecentAutopilotEvents(limit = 20): Promise<AutopilotEventRow[]> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_autopilot_events")
    .select("id,at,kind,action,reason,details")
    // Une ligne par vente cherchée : comptées par l'entonnoir, elles masqueraient ici les autres évènements.
    .neq("kind", "address_search")
    .order("at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data ?? [];
}
