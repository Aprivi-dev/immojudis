import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { getPublishedInformationAgentEmailTemplate } from "@/lib/admin-information-agent-email-template";
import { claimCronLease, releaseCronLease, type CronLease } from "@/lib/cron-lease.server";
import { runAdminInformationAgentAction } from "@/lib/information-agent";
import { createAdminInformationAgentDraft } from "@/lib/information-agent/draft";
import {
  INFORMATION_AGENT_PREVIEW_CHECK_FAILED_MESSAGE,
  previewAdminInformationAgentMission,
} from "@/lib/information-agent/preview";
import {
  findAutopilotCandidates,
  type AutopilotCandidate,
  type AutopilotCandidateSearch,
} from "@/lib/information-agent/autopilot-candidates";
import {
  autopilotRecipientTypeGaps,
  autopilotTemplateApproved,
  autopilotRoundtripExpiry,
  autopilotRoundtripProbeDue,
  currentPrivacyVersion,
  evaluateAutopilotReadiness,
  isActiveAdmin,
  loadPublishedTemplateFingerprint,
  loadRoundtripProof,
  loadVerifiedResendDomains,
  type AutopilotReadiness,
  type AutopilotRoundtripProof,
} from "@/lib/information-agent/autopilot-readiness";
import {
  AUTOPILOT_MANUAL_RUN_MARK,
  AUTOPILOT_MAX_PENDING_SIMULATED_DRAFTS,
  AUTOPILOT_ON_DEMAND_COOLDOWN_MS,
  autopilotBudgetDecision,
  autopilotCaps,
  autopilotRecipientType,
  autopilotRunGate,
  evaluateAutopilotSafety,
  isRecipientTypeClosedRefusal,
  type AutopilotContactType,
  type AutopilotSettings,
  type AutopilotStats,
} from "@/lib/information-agent/autopilot-rules";
import { informationAgentCapStructure } from "@/lib/information-agent/contact-structure";
import {
  informationAgentAudienceTemplateFingerprint,
  informationAgentTemplateFingerprint,
} from "@/lib/information-agent/template-fingerprint";
import {
  lastOnDemandAutopilotRunAt,
  loadAutopilotSettings,
  loadAutopilotStats,
  loadPendingSimulatedDrafts,
  recordAutopilotAutoStop,
  scheduledWouldSendSince,
  recordAutopilotEvent,
  syncAutopilotWarning,
} from "@/lib/information-agent/autopilot-settings";
import { reviewAutopilotTechnicalPause } from "@/lib/information-agent/autopilot-technical-pause";
import {
  assertInformationAgentSaleCurrent,
  isOutdatedDraft,
  INFORMATION_AGENT_SALE_HIDDEN_MESSAGE,
  InformationAgentSaleHiddenError,
} from "@/lib/information-agent/draft-checks";
import {
  INFORMATION_AGENT_CANARY_ONLY_MESSAGE,
  INFORMATION_AGENT_OUTBOUND_DISABLED_MESSAGE,
} from "@/lib/information-agent/config";
import {
  sendRoundtripProbe,
  type RoundtripProbeOutcome,
} from "@/lib/information-agent/roundtrip-probe";
import { asObject, cancelMission } from "@/lib/information-agent/mission-store";
import { OPERATIONAL_ALERT_IDENTIFIERS_KEY } from "@/lib/operational-alert-identifiers";
import { MAIL_DOMAIN_CHECK_BUDGET_MS } from "@/lib/information-agent/address-deliverability";
import { AdminDailyApprovalCapError } from "@/lib/information-agent/approval-cap";
import {
  InformationAgentSentButUnrecordedError,
  InformationAgentUnverifiedSendError,
} from "@/lib/information-agent/send";
import { ResendRejectedError } from "@/lib/resend-limits";
import { issueAutopilotTrigger, isUnverifiedSend } from "@/lib/information-agent/schemas";
import { AutopilotSendRefusedError } from "@/lib/information-agent/autopilot-send-guard";
import { PublicApiError } from "@/lib/api-errors";
import { startOfParisDay } from "@/lib/paris-time";

/**
 * Pilote automatique de l'agent d'information : UN passage (appelé par `pg_cron` toutes les 10 minutes, via la
 * route `/api/cron/information-agent-autopilot`, seulement si le mode n'est pas « off » ; ou lancé à la main par
 * un administrateur, en simulation seulement : `runInformationAgentAutopilotOnDemand`).
 *
 * C'est le SEUL expéditeur automatisé de l'agent, et il n'envoie rien lui-même : il prépare le brouillon, rend
 * l'aperçu, puis appelle `runAdminInformationAgentAction` avec l'action `approve_and_send` et `trigger:
 * autopilot`, comme le ferait un administrateur. Un seul chemin d'envoi (`approveAndSendMission`).
 *
 * - `simulation` : brouillons et aperçus, événements `would_send`, ZÉRO appel au fournisseur.
 * - `live` : envoi réel, seulement si le contrôle de préparation est satisfait (dont la version minimale de la
 *   politique de confidentialité, `AUTOPILOT_LEGAL_MIN_PRIVACY_VERSION`).
 * - Contenu : uniquement ce que `buildInformationRequestDraft` produit avec la révision de gabarit publiée, ou avec
 *   le modèle propre au destinataire (`recipient-templates.ts`).
 *   Aucun texte libre, aucun texte d'IA.
 * - Le gestionnaire ne relance JAMAIS d'exception après un envoi : il rend un résumé partiel (le rejeu d'un
 *   passage est sans danger : bail, `should_send = false`, clé d'idempotence du fournisseur).
 */
export type AutopilotRunSummary = {
  runId: string;
  status: "skipped" | "ran" | "stopped";
  code: string | null;
  mode: AutopilotSettings["mode"];
  examined: number;
  prepared: number;
  wouldSend: number;
  sent: number;
  skipped: Record<string, number>;
  /**
   * Erreurs du passage, par code (`draft_error`, `cancel_failed`, `preview_error`, `mark_failed`) : ni un candidat
   * écarté, ni une erreur d'API. Journalisées dans l'évènement `run` (`error_<code>`) et signalées par l'alerte
   * `run_errors`.
   */
  errors: Record<string, number>;
  warnings: string[];
  /** Passage à la demande arrêté par sa borne de temps (examen ou candidat non entamé). Jamais pour la tâche planifiée. */
  stoppedByTimeBudget: boolean;
  /** Passage à la demande refusé par le délai de 10 minutes (`on_demand_cooldown`) : temps restant ; null sinon. */
  retryAfterMs: number | null;
};

export type PreparedAutopilotDraft = {
  missionId: string;
  recipientEmail: string;
  recipientName: string | null;
  subject: string;
  bodyText: string;
  /** Déjà vu en simulation : pas de nouvel événement `would_send`. */
  alreadySimulated: boolean;
};

type AutopilotPreview = { blockers: string[]; fingerprint: string | null };

type SaleSnapshot = Parameters<typeof assertInformationAgentSaleCurrent>[0]["sale_snapshot"];

/** Brouillon simulé en attente, tel que le passage le relit avant de compter le plafond. */
type PendingSimulatedDraft = {
  missionId: string;
  saleId: string | null;
  saleSnapshot: SaleSnapshot;
  /** Préparé avant les règles actuelles (`isOutdatedDraft`). */
  outdated: boolean;
  /** Date de préparation : la rotation annule les plus anciens d'abord. */
  createdAt: string;
  /** Administrateur propriétaire : la rotation n'annule que ceux de l'administrateur d'exécution. */
  ownerId: string;
};

export type AutopilotDeps = {
  now: () => Date;
  random: () => number;
  newRunId: () => string;
  env: Readonly<Record<string, string | undefined>>;
  loadSettings: () => Promise<AutopilotSettings>;
  loadStats: (now: Date) => Promise<AutopilotStats>;
  readiness: (
    settings: AutopilotSettings,
    stats: AutopilotStats,
    now: Date,
  ) => Promise<AutopilotReadiness>;
  isAdmin: (userId: string | null) => Promise<boolean>;
  /** Preuve d'aller-retour la plus récente (attestation, réponse réelle ou sonde reçue), ou null. */
  loadRoundtripProof: (now: Date) => Promise<AutopilotRoundtripProof | null>;
  /** Envoie une sonde d'aller-retour à notre propre domaine de réception, au plus une par 24 heures. */
  sendRoundtripProbe: (now: Date) => Promise<RoundtripProbeOutcome>;
  claimLease: () => Promise<CronLease>;
  releaseLease: (token: string) => Promise<void>;
  /** Heure du dernier passage lancé à la main journalisé depuis `since`, ou null. */
  lastOnDemandRunAt: (since: Date) => Promise<Date | null>;
  /** Un envoi simulé d'un passage planifié a-t-il été journalisé depuis `since` (`scheduledWouldSendSince`) ? */
  scheduledWouldSendSince: (since: Date) => Promise<boolean>;
  findCandidates: (
    settings: AutopilotSettings,
    now: Date,
    limit: number,
    shouldStop: () => boolean,
    stats: AutopilotStats,
  ) => Promise<AutopilotCandidateSearch>;
  prepareDraft: (
    candidate: AutopilotCandidate,
    settings: AutopilotSettings,
    runId: string,
  ) => Promise<PreparedAutopilotDraft | { skip: string }>;
  preview: (
    draft: PreparedAutopilotDraft,
    settings: AutopilotSettings,
    runId: string,
  ) => Promise<AutopilotPreview>;
  cancelDraft: (missionId: string, settings: AutopilotSettings) => Promise<void>;
  markSimulated: (missionId: string) => Promise<void>;
  /** Brouillons simulés en attente de validation (« Prêtes à valider ») : leur nombre et ceux à relire. */
  listPendingSimulatedDrafts: () => Promise<{ total: number; drafts: PendingSimulatedDraft[] }>;
  /** La vente du brouillon a changé depuis sa préparation (refus 409 du contrôle de l'aperçu), ou ses questions. */
  draftIsStale: (draft: PendingSimulatedDraft) => Promise<boolean>;
  send: (
    draft: PreparedAutopilotDraft,
    fingerprint: string,
    settings: AutopilotSettings,
    runId: string,
    checks: Record<string, string | number | boolean | null>,
  ) => Promise<void>;
  record: typeof recordAutopilotEvent;
  autoStop: typeof recordAutopilotAutoStop;
  reviewTechnicalPause: typeof reviewAutopilotTechnicalPause;
  warning: typeof syncAutopilotWarning;
};

const KNOWN_WARNINGS = [
  "bounce_early",
  "bounce_rate",
  "policy_rejections",
  "delivery_rate",
  "oppositions",
  "api_errors",
  "delayed_24h",
] as const;
/**
 * Avertissement d'échéance de l'aller-retour (`information_agent.autopilot.warning.roundtrip_expiry`), ouvert dès
 * 25 jours et maintenu après l'expiration à 30 jours, jusqu'à une nouvelle preuve : les sondes n'aboutissent plus.
 * Une alerte ouverte n'est renotifiée qu'une fois par 24 heures (`app_private.sync_operational_alert`) : au plus un
 * e-mail par jour, et le premier après l'échéance porte l'état `expired`. RÈGLE LIÉE : libellé dans `operational-alert-labels.ts`.
 */
const ROUNDTRIP_EXPIRY_WARNING = "roundtrip_expiry";
const SIMULATION_PER_RUN = 5;
/**
 * Places rendues par la rotation des brouillons simulés quand le plafond est atteint (décision du propriétaire du
 * 26/11/2026, relecture de la PR #574) : une seule, et au plus une rotation par jour de Paris, tant qu'aucun passage
 * planifié n'a fait d'envoi simulé ce jour-là. Un tel envoi suffit à faire compter la journée
 * (`clean_simulation_days`) ; au-delà, chaque rotation n'ajouterait qu'un aperçu, donc un risque de rejet de
 * politique, et annulerait des brouillons encore à relire.
 */
const SIMULATION_ROTATED_PLACES = 1;
const LIVE_PER_RUN = 3;
/**
 * Bail du passage : `maxDuration = 300` de la route, plus 30 secondes de marge (T30, 14/11/2026). Un passage coupé
 * par la plateforme ne tient plus la place du suivant, 10 minutes plus tard (avec 600 secondes, le bail expirait
 * au moment même de ce passage).
 */
const AUTOPILOT_LEASE_SECONDS = 330;
/**
 * Brouillons simulés en attente relus au plus par passage : le double du plafond. Le pilote n'en crée pas au-delà
 * du plafond ; seuls des brouillons antérieurs au lot B pourraient dépasser, ils seraient relus aux passages suivants.
 */
const PENDING_REVIEW_LIMIT = 2 * AUTOPILOT_MAX_PENDING_SIMULATED_DRAFTS;
/**
 * Durée maximale admise d'une étape du passage (relecture d'un brouillon simulé en attente, page de la file, examen
 * d'une vente, brouillon et aperçu d'un candidat) : le contrôle DNS, borné, plus les lectures et écritures en base.
 * La recherche d'adresse (15 s) n'en fait pas partie : elle a lieu après les envois (`autopilot-address-search.ts`).
 */
const AUTOPILOT_STEP_MAX_MS = MAIL_DOMAIN_CHECK_BUDGET_MS + 3_000;

/**
 * Passage lancé à la main : administrateur vérifié par le serveur (jamais une valeur du client), motif, et heure
 * à laquelle le travail doit être fini (borne de la route qui l'appelle) : aucune étape n'est entamée si elle
 * risque de la dépasser.
 */
export type AutopilotOnDemandRequest = { adminId: string; reason: string; finishBy: Date };

/**
 * Refus attendus d'un brouillon : les garde-fous de `createAdminInformationAgentDraft` refusent par une
 * `PublicApiError` 400 (aucune lacune, aucune adresse, question non admise) ou 409 (délai de 30 jours, vente déjà
 * sollicitée, opposition, greffe ou adresse retrouvée). Tout le reste (base, bogue, 404 d'une relecture, 503) est
 * une erreur du passage.
 */
const EXPECTED_DRAFT_REFUSAL_STATUSES: ReadonlySet<number> = new Set([400, 409]);

function isExpectedDraftRefusal(error: unknown): boolean {
  return error instanceof PublicApiError && EXPECTED_DRAFT_REFUSAL_STATUSES.has(error.status);
}

/** Annulation d'un brouillon du pilote impossible : remonte marquée comme telle, jamais avalée. */
export class AutopilotDraftCancelError extends Error {
  constructor(cause: unknown) {
    super("Autopilot draft cancellation failed", { cause });
    this.name = "AutopilotDraftCancelError";
  }
}

async function cancelAutopilotDraft(adminId: string, missionId: string): Promise<void> {
  try {
    await cancelMission({ adminId, missionId });
  } catch (error) {
    throw new AutopilotDraftCancelError(error);
  }
}

/**
 * Nature d'une erreur pour les journaux : nom et code (base, fournisseur), jamais le message (il peut porter une
 * adresse).
 */
function errorKind(error: unknown): { name: string; code: string | null } | null {
  if (error == null) return null;
  const code = (error as { code?: unknown } | null)?.code;
  return {
    name: error instanceof Error ? error.name : typeof error,
    code: typeof code === "string" ? code.slice(0, 20) : null,
  };
}

function actingAuth(userId: string): SupabaseAuthContext {
  return {
    supabase: supabaseAdmin as unknown as SupabaseAuthContext["supabase"],
    userId,
    claims: {} as SupabaseAuthContext["claims"],
    accountTier: "premium",
    userRole: "admin",
    isAdmin: true,
    hasProfile: true,
  };
}

/** Motifs d'aperçu que la simulation tolère : elle n'envoie jamais, l'environnement peut donc rester fermé. */
export function blockersAfterSimulationTolerance(blockers: readonly string[]): string[] {
  return blockers.filter(
    (blocker) =>
      blocker !== INFORMATION_AGENT_OUTBOUND_DISABLED_MESSAGE &&
      blocker !== INFORMATION_AGENT_CANARY_ONLY_MESSAGE,
  );
}

export function defaultAutopilotDeps(
  overrides: Partial<AutopilotDeps> = {},
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): AutopilotDeps {
  return {
    now: () => new Date(),
    random: Math.random,
    newRunId: randomUUID,
    env,
    loadSettings: loadAutopilotSettings,
    loadStats: loadAutopilotStats,
    readiness: async (settings, stats, now) =>
      evaluateAutopilotReadiness({
        settings,
        stats,
        env,
        now,
        roundtripProof: await loadRoundtripProof(now),
        actingAdminIsAdmin: await isActiveAdmin(settings.actingAdminId),
        privacyVersion: currentPrivacyVersion(),
        verifiedResendDomains: await loadVerifiedResendDomains(
          env.RESEND_API_KEY?.trim(),
          fetchImpl,
        ),
        publishedTemplate: await loadPublishedTemplateFingerprint(),
      }),
    isAdmin: isActiveAdmin,
    loadRoundtripProof,
    sendRoundtripProbe: (now) => sendRoundtripProbe({ env, now, fetchImpl }),
    claimLease: () => claimCronLease("information-agent-autopilot", AUTOPILOT_LEASE_SECONDS),
    releaseLease: (token) => releaseCronLease("information-agent-autopilot", token),
    lastOnDemandRunAt: lastOnDemandAutopilotRunAt,
    scheduledWouldSendSince,
    findCandidates: (settings, now, limit, shouldStop, stats) =>
      findAutopilotCandidates({ settings, stats, now, limit, env, shouldStop }),
    prepareDraft: (candidate, settings, runId) =>
      prepareAutopilotDraft(candidate, settings, runId, env),
    preview: async (draft, settings, runId) => {
      const response = await previewAdminInformationAgentMission({
        auth: actingAuth(settings.actingAdminId ?? ""),
        env: env as NodeJS.ProcessEnv,
        input: {
          missionId: draft.missionId,
          recipientEmail: draft.recipientEmail,
          recipientName: draft.recipientName,
          subject: draft.subject,
          bodyText: draft.bodyText,
          recipientOriginUrl: null,
        },
        trigger: issueAutopilotTrigger(runId),
      });
      return { blockers: response.blockers, fingerprint: response.fingerprint };
    },
    cancelDraft: (missionId, settings) =>
      cancelAutopilotDraft(settings.actingAdminId ?? "", missionId),
    // Fusion faite par la base, en une instruction (T8) : aucune lecture préalable qui, en échec, ferait écraser
    // `metadata` (le brouillon passerait pour celui d'un administrateur). Refus contrôlé si ce n'est plus un
    // brouillon du pilote ; toute erreur remonte.
    markSimulated: async (missionId) => {
      const { error } = await supabaseAdmin.rpc("mark_information_agent_autopilot_simulated", {
        p_mission_id: missionId,
      });
      if (error) throw error;
    },
    listPendingSimulatedDrafts: async () => {
      const { rows, total } = await loadPendingSimulatedDrafts({ limit: PENDING_REVIEW_LIMIT });
      return {
        total,
        drafts: rows.map((row) => ({
          missionId: row.id,
          saleId: row.sale_id,
          saleSnapshot: row.sale_snapshot,
          outdated: isOutdatedDraft(row),
          createdAt: row.created_at,
          ownerId: row.user_id,
        })),
      };
    },
    draftIsStale: async (draft) =>
      draft.outdated ||
      reusedDraftIsStale({ sale_id: draft.saleId, sale_snapshot: draft.saleSnapshot }),
    send: async (draft, fingerprint, settings, runId, checks) => {
      await runAdminInformationAgentAction({
        auth: actingAuth(settings.actingAdminId ?? ""),
        input: {
          action: "approve_and_send",
          missionId: draft.missionId,
          approvalConfirmed: true,
          previewFingerprint: fingerprint,
          recipientEmail: draft.recipientEmail,
          recipientName: draft.recipientName,
          recipientOriginUrl: null,
          subject: draft.subject,
          bodyText: draft.bodyText,
        },
        fetchImpl,
        trigger: issueAutopilotTrigger(runId, checks),
      });
    },
    record: recordAutopilotEvent,
    autoStop: recordAutopilotAutoStop,
    reviewTechnicalPause: reviewAutopilotTechnicalPause,
    warning: syncAutopilotWarning,
    ...overrides,
  };
}

/**
 * Brouillon réutilisé devenu caduc : la vente a changé depuis sa préparation (date ou mise à prix), ou n'est plus
 * disponible. Même contrôle que l'aperçu (`assertInformationAgentSaleCurrent`) : son refus (409) n'est pas un rejet
 * de politique, le brouillon est annulé et le candidat écarté `draft_stale` (T1, 14/11/2026). Le délai de 30 jours
 * par destinataire, l'autre cause d'un tel refus, est appliqué dès la sélection. Une vente que le site ne montre pas
 * peut réapparaître : son brouillon n'est pas caduc, l'aperçu le retient (`sale_hidden`).
 */
async function reusedDraftIsStale(
  mission: Parameters<typeof assertInformationAgentSaleCurrent>[0],
): Promise<boolean> {
  try {
    await assertInformationAgentSaleCurrent(mission);
    return false;
  } catch (error) {
    if (error instanceof InformationAgentSaleHiddenError) return false;
    if (error instanceof PublicApiError && error.status === 409) return true;
    throw error;
  }
}

/** Modèle que reçoit ce type de destinataire : sa révision, la clé où le brouillon l'enregistre, et un refus éventuel. */
async function recipientTemplateState(
  recipientType: AutopilotContactType,
  settings: AutopilotSettings,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ refusal: string | null; revisionKey: string; revision: number | string | null }> {
  if (recipientType !== "lawyer") {
    return {
      refusal: autopilotRecipientTypeGaps(recipientType, env)[0] ?? null,
      revisionKey: "recipient_template_revision",
      revision: informationAgentAudienceTemplateFingerprint(recipientType),
    };
  }
  const template = await getPublishedInformationAgentEmailTemplate();
  const approved = autopilotTemplateApproved(
    informationAgentTemplateFingerprint(template.content),
    env,
  );
  return {
    refusal: settings.mode === "live" && !approved ? "template_not_approved" : null,
    revisionKey: "email_content_template_revision",
    revision: template.revision,
  };
}

/**
 * Brouillon du pilote pour un candidat : le brouillon du pilote est réutilisé s'il est à jour (même destinataire, même
 * révision du modèle qu'il reçoit, règles actuelles, vente inchangée), sinon régénéré, ou annulé s'il
 * est caduc. Un brouillon d'administrateur n'est jamais touché (le candidat est écarté en amont s'il en existe un).
 * En mode réel, rien n'est préparé pour un avocat si le modèle publié n'est pas approuvé pour l'envoi automatique
 * (publié pendant le passage, par exemple) ; pour un autre destinataire, dans tous les modes, si une condition de son
 * type ne tient plus.
 */
export async function prepareAutopilotDraft(
  candidate: AutopilotCandidate,
  settings: AutopilotSettings,
  runId: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<PreparedAutopilotDraft | { skip: string }> {
  const adminId = settings.actingAdminId ?? "";
  const { recipientType } = candidate;
  const template = await recipientTemplateState(recipientType, settings, env);
  if (template.refusal) return { skip: template.refusal };
  const { data, error } = await supabaseAdmin
    .from("information_agent_missions")
    .select("*")
    .eq("sale_id", candidate.saleId)
    .eq("user_id", adminId)
    .in("status", ["draft", "failed"])
    .limit(5);
  if (error) throw error;
  const own = (data ?? []).filter((row) => asObject(row.metadata).trigger === "autopilot");
  const current = own.find(
    (row) =>
      row.status === "draft" &&
      row.recipient_email.toLowerCase() === candidate.email &&
      autopilotRecipientType({
        recipientKind: row.recipient_kind,
        questionAudience: asObject(row.metadata).question_audience,
        recipientOrigin: asObject(row.metadata).address_origin,
      }) === recipientType &&
      asObject(row.metadata)[template.revisionKey] === template.revision &&
      !isOutdatedDraft(row),
  );
  if (current) {
    if (await reusedDraftIsStale(current)) {
      await cancelAutopilotDraft(adminId, current.id);
      return { skip: "draft_stale" };
    }
    return {
      missionId: current.id,
      recipientEmail: current.recipient_email,
      recipientName: current.recipient_name,
      subject: current.subject,
      bodyText: current.body_text,
      alreadySimulated: asObject(current.metadata).autopilot_simulated === true,
    };
  }
  // Révision changée (ou brouillon périmé) : régénération, jamais un texte d'un ancien modèle.
  // Un envoi « à vérifier » ne s'annule pas : ses délais refusent le nouveau brouillon, et la vente est passée.
  for (const row of own.filter((mission) => !isUnverifiedSend(mission))) {
    await cancelAutopilotDraft(adminId, row.id);
  }
  const created = await createAdminInformationAgentDraft({
    auth: actingAuth(adminId),
    input: { saleId: candidate.saleId },
    trigger: issueAutopilotTrigger(runId),
    autopilotCourtRegistry: recipientType === "court_registry",
  });
  const mission = created.mission;
  if (
    mission.recipientEmail.toLowerCase() !== candidate.email ||
    autopilotRecipientType(mission) !== recipientType
  ) {
    await cancelAutopilotDraft(adminId, mission.id);
    return { skip: "draft_recipient_mismatch" };
  }
  return {
    missionId: mission.id,
    recipientEmail: mission.recipientEmail,
    recipientName: mission.recipientName,
    subject: mission.subject,
    bodyText: mission.bodyText,
    alreadySimulated: false,
  };
}

function emptySummary(runId: string, mode: AutopilotSettings["mode"]): AutopilotRunSummary {
  return {
    runId,
    status: "skipped",
    code: null,
    mode,
    examined: 0,
    prepared: 0,
    wouldSend: 0,
    sent: 0,
    skipped: {},
    errors: {},
    warnings: [],
    stoppedByTimeBudget: false,
    retryAfterMs: null,
  };
}

/**
 * Relecture des brouillons simulés en attente : `pending`, ceux qui comptent encore pour le plafond ; `kept`, ceux
 * relus et gardés ; `complete`, vrai si tous ont été relus, sans erreur.
 */
type PendingReview = { pending: number; kept: PendingSimulatedDraft[]; complete: boolean };

/**
 * Brouillons simulés en attente qui comptent encore pour le plafond : chacun est relu comme à l'aperçu, et celui
 * dont la vente a changé est annulé (`draft_stale`) au lieu de bloquer la simulation jusqu'à une action humaine.
 * Une relecture ou une annulation impossible est une erreur du passage ; le brouillon reste compté. Une relecture
 * est une étape au sens de la borne de temps (`shouldStop`) : les brouillons non relus restent comptés.
 */
async function pendingAfterStaleReview(
  deps: AutopilotDeps,
  settings: AutopilotSettings,
  skip: (code: string) => void,
  runError: (code: string, error: unknown, saleId: string | null) => void,
  shouldStop: () => boolean,
): Promise<PendingReview> {
  const { total, drafts } = await deps.listPendingSimulatedDrafts();
  let pending = total;
  const kept: PendingSimulatedDraft[] = [];
  // Liste tronquée (plus de brouillons en attente que la relecture n'en lit) : relecture incomplète.
  let complete = drafts.length === total;
  for (const draft of drafts) {
    if (shouldStop()) {
      complete = false;
      break;
    }
    try {
      if (!(await deps.draftIsStale(draft))) {
        kept.push(draft);
        continue;
      }
      await deps.cancelDraft(draft.missionId, settings);
    } catch (error) {
      const code =
        error instanceof AutopilotDraftCancelError ? "cancel_failed" : "stale_check_failed";
      runError(code, error, draft.saleId);
      complete = false;
      continue;
    }
    skip("draft_stale");
    pending -= 1;
  }
  return { pending, kept, complete };
}

/**
 * Rotation des brouillons simulés (simulation seulement, décision du propriétaire du 26/11/2026) : plafond encore
 * atteint après la relecture, le pilote annule ses brouillons simulés en attente les plus anciens, jamais envoyés,
 * juste assez pour rendre `SIMULATION_ROTATED_PLACES` place, au lieu d'attendre qu'un administrateur en envoie ou en
 * annule. Le passage garde `simulated_backlog`, sans rotation ni erreur :
 * - si la relecture est incomplète ou en erreur (les plus anciens ne sont pas connus avec certitude) ;
 * - si aucun brouillon en attente n'appartient à l'administrateur d'exécution (`cancelMission` n'annule que les
 *   siens : après un changement d'administrateur, ceux de l'ancien restent à traiter à la main) ;
 * - si un passage planifié a déjà fait un envoi simulé ce jour de Paris (`dayStart`) : la journée compte déjà.
 * Chaque lecture ou annulation est une étape au sens de la borne de temps ; chaque annulation laisse un évènement
 * `skip` `draft_rotated` (vente et mission) : le journal dit que c'est le pilote, pas un administrateur. Une
 * annulation impossible est une erreur du passage (`cancel_failed`) et arrête la rotation.
 */
async function pendingAfterRotation(
  deps: AutopilotDeps,
  settings: AutopilotSettings,
  runId: string,
  dayStart: Date,
  review: PendingReview,
  skip: (code: string) => void,
  runError: (code: string, error: unknown, saleId: string | null) => void,
  shouldStop: () => boolean,
): Promise<number> {
  let pending = review.pending;
  const target = AUTOPILOT_MAX_PENDING_SIMULATED_DRAFTS - SIMULATION_ROTATED_PLACES;
  if (!review.complete || pending <= target) return pending;
  const oldestFirst = review.kept
    .filter((draft) => draft.ownerId === settings.actingAdminId)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  if (!oldestFirst.length || shouldStop()) return pending;
  if (await deps.scheduledWouldSendSince(dayStart)) return pending;
  for (const draft of oldestFirst) {
    if (pending <= target) break;
    if (shouldStop()) break;
    try {
      await deps.cancelDraft(draft.missionId, settings);
    } catch (error) {
      runError("cancel_failed", error, draft.saleId);
      break;
    }
    skip("draft_rotated");
    pending -= 1;
    await deps.record("skip", runId, {
      code: "draft_rotated",
      saleId: draft.saleId,
      missionId: draft.missionId,
    });
  }
  return pending;
}

/**
 * Passage en mode réel : les brouillons simulés encore en attente sont annulés. Ils n'ont servi qu'à la simulation ; le
 * pilote reprend leurs ventes avec un brouillon neuf. Seuls ceux de l'administrateur d'exécution (`cancelMission`
 * n'annule que les siens). Chaque annulation est journalisée ; une annulation impossible est une erreur du passage.
 */
async function cancelSimulatedDrafts(
  deps: AutopilotDeps,
  settings: AutopilotSettings,
  runId: string,
  skip: (code: string) => void,
  runError: (code: string, error: unknown, saleId: string | null) => void,
): Promise<void> {
  const { drafts } = await deps.listPendingSimulatedDrafts();
  for (const draft of drafts.filter(({ ownerId }) => ownerId === settings.actingAdminId)) {
    try {
      await deps.cancelDraft(draft.missionId, settings);
    } catch (error) {
      runError("cancel_failed", error, draft.saleId);
      continue;
    }
    skip("simulated_draft_cancelled");
    await deps.record("skip", runId, {
      code: "simulated_draft_cancelled",
      saleId: draft.saleId,
      missionId: draft.missionId,
    });
  }
}

/** Sonde d'aller-retour. Son échec n'arrête pas le passage : la base en garde la raison. */
async function sendProbe(deps: AutopilotDeps, runId: string, now: Date): Promise<void> {
  try {
    const outcome = await deps.sendRoundtripProbe(now);
    // Une seule sonde par 24 heures : « déjà partie » est l'état ordinaire de chaque passage, sans trace.
    if (outcome !== "already_claimed") {
      console.info(
        JSON.stringify({
          scope: "information_agent.autopilot",
          level: "info",
          runId,
          code: `roundtrip_probe_${outcome}`,
        }),
      );
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        scope: "information_agent.autopilot",
        level: "error",
        runId,
        code: "roundtrip_probe_error",
        error: errorKind(error),
      }),
    );
  }
}

/** Passage de la tâche planifiée (`pg_cron`), dans la plage horaire seulement. */
export async function runInformationAgentAutopilot(
  overrides: Partial<AutopilotDeps> = {},
): Promise<AutopilotRunSummary> {
  return runAutopilotPass(defaultAutopilotDeps(overrides), null);
}

/**
 * Passage de SIMULATION lancé à la main par un administrateur : le même passage que la tâche planifiée (bail,
 * règles, bornes), sans exiger la plage horaire. Refusé (`not_simulation`) si le mode lu au début du passage n'est
 * pas « simulation », et (`on_demand_cooldown`) si un autre a été lancé à la main il y a moins de 10 minutes.
 */
export async function runInformationAgentAutopilotOnDemand(
  request: AutopilotOnDemandRequest,
): Promise<AutopilotRunSummary> {
  return runAutopilotPass(defaultAutopilotDeps(), request);
}

/**
 * Le passage, dépendances injectées : pour les tests seulement. L'application passe par
 * `runInformationAgentAutopilot` (tâche planifiée) ou `runInformationAgentAutopilotOnDemand` (administrateur).
 */
export async function runAutopilotPass(
  deps: AutopilotDeps,
  onDemand: AutopilotOnDemandRequest | null,
): Promise<AutopilotRunSummary> {
  const runId = deps.newRunId();
  const now = deps.now();
  let settings = await deps.loadSettings();
  const summary = emptySummary(runId, settings.mode);
  const finish = (status: AutopilotRunSummary["status"], code: string | null) => {
    summary.status = status;
    summary.code = code;
    return summary;
  };

  // 1. Mode, arrêt, pause, plage horaire : aucune lecture de candidat tant qu'une de ces portes est fermée.
  //    Une pause technique se vérifie à toute heure : le passage ne fait alors rien d'autre.
  const technicalPause = onDemand ? null : settings.technicalPauseReason;
  const gate = autopilotRunGate(settings, now, { onDemand: onDemand !== null });
  if (!gate.ok && !technicalPause) return finish("skipped", gate.code);
  // Production seulement : un environnement de prévisualisation ne travaille jamais sur les vraies fiches.
  if (deps.env.VERCEL_ENV !== "production") return finish("skipped", "not_production");

  const lease = await deps.claimLease();
  if (lease.kind === "busy") return finish("skipped", "busy");

  // RÈGLE LIÉE : `clean_simulation_days` (migration 20261119100820) ne compte pas les envois simulés d'un passage à
  // la main. Elle les reconnaît par la trace `run` de début, qui porte cette marque et le même `runId` et s'écrit
  // avant eux ; les deux changent ensemble.
  const onDemandDetails: Record<string, string | boolean> = onDemand
    ? { ...AUTOPILOT_MANUAL_RUN_MARK, actorId: onDemand.adminId, reason: onDemand.reason }
    : {};
  try {
    if (onDemand) {
      // Lu sous le bail : deux demandes simultanées ne passent pas toutes les deux.
      const last = await deps.lastOnDemandRunAt(
        new Date(now.getTime() - AUTOPILOT_ON_DEMAND_COOLDOWN_MS),
      );
      if (last) {
        summary.retryAfterMs = last.getTime() + AUTOPILOT_ON_DEMAND_COOLDOWN_MS - now.getTime();
        return finish("skipped", "on_demand_cooldown");
      }
      // Trace posée dès maintenant (journal en ajout seul ; l'événement de fin la complète) : une exception ou un
      // arrêt automatique la laisse, et le délai de 10 minutes s'applique quand même.
      await deps.record("run", runId, {
        mode: settings.mode,
        code: "on_demand_started",
        ...onDemandDetails,
      });
    }
    let stats = await deps.loadStats(now);

    if (technicalPause) {
      // Une cause qui demande un humain arrête le pilote ; la base ignore ici une cause technique, déjà en pause.
      const { stop } = evaluateAutopilotSafety(stats);
      if (stop) await deps.autoStop(stop.code, {});
      const outcome = await deps.reviewTechnicalPause();
      if (outcome === "resumed") return finish("ran", "technical_resumed");
      if (outcome !== "paused") return finish("stopped", stop?.code ?? technicalPause);
      // Sa réception prouvera que l'envoi marche de nouveau : condition de la reprise en mode réel.
      if (settings.mode === "live") await sendProbe(deps, runId, now);
      return finish("skipped", "paused");
    }

    // 2. Arrêts automatiques et alertes à la moitié des seuils.
    const safety = evaluateAutopilotSafety(stats);
    summary.warnings = safety.warnings;
    for (const code of KNOWN_WARNINGS) await deps.warning(code, safety.warnings.includes(code));
    // Échéance de la preuve d'aller-retour la plus récente : sans cet avertissement, le mode réel resterait figé
    // en `not_ready` sans que personne le voie. Aucune preuve : rien à rappeler (la RPC refuse alors le mode réel,
    // l'écran le dit).
    // Preuve illisible (panne de la base) : en simulation, le passage continue sans toucher à l'avertissement (il
    // n'envoie rien, et l'échéance sera relue au passage suivant) ; en réel, il s'arrête là, sans rien envoyer.
    const proofRead = await deps.loadRoundtripProof(now).then(
      (proof) => ({ ok: true as const, proof }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    if (!proofRead.ok) {
      console.error(
        JSON.stringify({
          scope: "information_agent.autopilot",
          level: "error",
          runId,
          code: "roundtrip_proof_error",
          error: errorKind(proofRead.error),
        }),
      );
      if (settings.mode === "live" && !onDemand) {
        await deps.record("run", runId, { code: "roundtrip_proof_error" });
        return finish("skipped", "roundtrip_proof_error");
      }
    } else {
      const { proof } = proofRead;
      const roundtrip = autopilotRoundtripExpiry(proof, now);
      await deps.warning(
        ROUNDTRIP_EXPIRY_WARNING,
        roundtrip.state === "expiring" || roundtrip.state === "expired",
        {
          state: roundtrip.state,
          age_days: roundtrip.ageDays,
          expires_at: roundtrip.expiresAt,
          // Preuve retenue : nature et dossier, jamais d'adresse. Le dossier, un identifiant, va sous la clé
          // réservée de l'alerte : lu en base, jamais notifié.
          proof_source: proof?.source ?? null,
          [OPERATIONAL_ALERT_IDENTIFIERS_KEY]: { proof_case_id: proof?.caseId ?? null },
          runbook: "docs/runbooks/information-agent.md, « Sonde automatique d’aller-retour »",
        },
      );
    }
    // Le pilote tourne : l'alerte critique d'un arrêt automatique précédent (réactivé à la main) se referme.
    await deps.warning("auto_stop", false);
    if (safety.stop) {
      await deps.autoStop(safety.stop.code, { examined: stats.autopilotTotal });
      return finish("stopped", safety.stop.code);
    }
    if (safety.pause) {
      await deps.autoStop(safety.pause.code, {}, safety.pause.hours);
      return finish("stopped", safety.pause.code);
    }

    // 3. Administrateur d'exécution : rétrogradé ou supprimé, le pilote s'arrête.
    if (!(await deps.isAdmin(settings.actingAdminId))) {
      await deps.autoStop("acting_admin_invalid", {});
      return finish("stopped", "acting_admin_invalid");
    }

    // Sonde d'aller-retour, avant le contrôle de préparation : elle repart même quand son absence bloque le mode
    // réel. Elle n'est une preuve qu'une fois reçue par le webhook, donc au plus tôt pour le passage suivant. Non
    // reçue, l'alerte `information_agent.roundtrip.missing` s'ouvre à l'échéance.
    if (!onDemand && proofRead.ok && autopilotRoundtripProbeDue(proofRead.proof, now)) {
      await sendProbe(deps, runId, now);
    }

    // 4. Mode réel : contrôle de préparation à CHAQUE passage. La simulation s'en passe.
    if (settings.mode === "live") {
      const readiness = await deps.readiness(settings, stats, now);
      if (!readiness.ready) {
        await deps.record("run", runId, {
          code: "not_ready",
          failed: readiness.checks.filter((check) => !check.ok).map((check) => check.key),
        });
        return finish("skipped", "not_ready");
      }
    }

    const skip = (code: string, count = 1) => {
      summary.skipped[code] = (summary.skipped[code] ?? 0) + count;
    };
    // Erreur du passage : comptée et journalisée par son code, jamais rangée parmi les candidats écartés.
    const runError = (code: string, error: unknown, saleId: string | null) => {
      summary.errors[code] = (summary.errors[code] ?? 0) + 1;
      console.error(
        JSON.stringify({
          scope: "information_agent.autopilot",
          level: "error",
          runId,
          code,
          saleId,
          error: errorKind(error),
        }),
      );
    };

    // 5. Candidats : professionnel de l'annonce (classe A), puis greffe (classe C), d'un type ouvert.
    //    En simulation, les brouillons simulés en attente sont d'abord relus (ceux que la vente a rendus caducs sont annulés, `draft_stale`), puis plafonnés :
    //    plafond encore atteint, les plus anciens sont annulés pour rendre une place (`draft_rotated`) si aucun
    //    passage planifié n'a fait d'envoi simulé aujourd'hui ; sinon, aucune recherche (`simulated_backlog`), voir
    //    `pendingAfterRotation`. Un passage à la demande n'envoie jamais,
    //    quel que soit le mode relu (la garde de tête l'exige déjà) : il suit le chemin de la simulation, purge,
    //    rotation et plafond compris.
    const live = !onDemand && settings.mode === "live";
    // Borne de temps du seul passage à la demande ; la tâche planifiée n'en a pas (`Infinity`). Une étape n'est
    // entamée que si elle peut finir avant l'heure, même à sa durée maximale.
    const finishBy = onDemand ? onDemand.finishBy.getTime() : Infinity;
    const timeUp = () => {
      if (deps.now().getTime() + AUTOPILOT_STEP_MAX_MS > finishBy) {
        summary.stoppedByTimeBudget = true;
      }
      return summary.stoppedByTimeBudget;
    };
    let wanted = LIVE_PER_RUN;
    if (live) {
      await cancelSimulatedDrafts(deps, settings, runId, skip, runError);
    } else {
      const review = await pendingAfterStaleReview(deps, settings, skip, runError, timeUp);
      const pending = await pendingAfterRotation(
        deps,
        settings,
        runId,
        startOfParisDay(now),
        review,
        skip,
        runError,
        timeUp,
      );
      wanted = Math.min(SIMULATION_PER_RUN, AUTOPILOT_MAX_PENDING_SIMULATED_DRAFTS - pending);
    }
    const backlog = wanted <= 0;
    const search: AutopilotCandidateSearch = backlog
      ? { candidates: [], skipped: { simulated_backlog: 1 }, examined: 0 }
      : await deps.findCandidates(settings, now, wanted, timeUp, stats);
    summary.examined = search.examined;
    for (const [code, count] of Object.entries(search.skipped)) skip(code, count);

    for (const candidate of search.candidates) {
      // Le candidat en cours se termine ; le suivant n'est pas entamé une fois l'heure passée.
      if (timeUp()) break;
      // Relecture de l'interrupteur et des compteurs avant CHAQUE envoi.
      settings = await deps.loadSettings();
      if (settings.mode !== summary.mode || settings.autoStoppedAt || settings.mode === "off") {
        skip("interrupted");
        break;
      }
      stats = await deps.loadStats(deps.now());
      const caps = autopilotCaps(stats, settings, deps.env, deps.now());
      const budget = autopilotBudgetDecision({
        stats,
        caps,
        recipientType: candidate.recipientType,
        domain: candidate.domain,
        structure: informationAgentCapStructure(candidate),
        court: candidate.tribunalCode,
        now: deps.now(),
        random: deps.random(),
      });
      if (!budget.ok) {
        skip(budget.code);
        if (budget.scope === "run") break;
        continue;
      }

      let draft: Awaited<ReturnType<AutopilotDeps["prepareDraft"]>>;
      try {
        draft = await deps.prepareDraft(candidate, settings, runId);
      } catch (error) {
        // Brouillon refusé par les garde-fous (délai de 30 jours, vente déjà sollicitée, opposition…) : on passe.
        if (isExpectedDraftRefusal(error)) skip("draft_refused");
        else {
          const code = error instanceof AutopilotDraftCancelError ? "cancel_failed" : "draft_error";
          runError(code, error, candidate.saleId);
        }
        continue;
      }
      if ("skip" in draft) {
        skip(draft.skip);
        continue;
      }
      summary.prepared += 1;

      const preview = await deps.preview(draft, settings, runId);
      // Vente masquée depuis la lecture de la file : ni rejet de politique, ni annulation, le brouillon est gardé.
      if (preview.blockers.includes(INFORMATION_AGENT_SALE_HIDDEN_MESSAGE)) {
        skip("sale_hidden");
        continue;
      }
      const tolerated = live
        ? preview.blockers
        : blockersAfterSimulationTolerance(preview.blockers);
      // Contrôle qui n'a pas pu s'exécuter (panne passagère) : rien n'est refusé. Erreur du passage, jamais un rejet
      // de politique (arrêt automatique) ; le brouillon est gardé, le passage suivant refait l'aperçu.
      const blockers = tolerated.filter(
        (blocker) => blocker !== INFORMATION_AGENT_PREVIEW_CHECK_FAILED_MESSAGE,
      );
      const checkFailed = blockers.length < tolerated.length;
      if (checkFailed && !blockers.length) {
        runError("preview_error", null, candidate.saleId);
        continue;
      }
      if (blockers.length || !preview.fingerprint) {
        const code = blockers.some((blocker) => /mention commerciale/i.test(blocker))
          ? "content_rejected"
          : "policy_rejected";
        skip(code);
        await deps.record("skip", runId, {
          code,
          saleId: candidate.saleId,
          blockers: blockers.length,
        });
        try {
          await deps.cancelDraft(draft.missionId, settings);
        } catch (error) {
          runError("cancel_failed", error, candidate.saleId);
        }
        continue;
      }

      if (!live) {
        // Seuls les brouillons journalisés « aurait envoyé » pendant ce passage comptent : un brouillon déjà
        // simulé par un passage précédent reste en attente sans être recompté.
        if (!draft.alreadySimulated) {
          try {
            await deps.markSimulated(draft.missionId);
          } catch (error) {
            // Brouillon gardé sans marque ni évènement : le passage suivant le reprend et le marque.
            runError("mark_failed", error, candidate.saleId);
            continue;
          }
          await deps.record("would_send", runId, {
            saleId: candidate.saleId,
            missionId: draft.missionId,
          });
          summary.wouldSend += 1;
        }
        continue;
      }

      // Envoi réel : un seul chemin, celui de l'administrateur, avec trigger = autopilot.
      try {
        await deps.send(draft, preview.fingerprint, settings, runId, {
          phase: caps.phase.index,
          day_cap: caps.dayCap,
          sent_today: stats.sentTodayTotal,
          opposition_checked: true,
          template_revision_current: true,
        });
      } catch (error) {
        if (error instanceof InformationAgentUnverifiedSendError) {
          await deps.autoStop("unverified_send", { saleId: candidate.saleId });
          return finish("stopped", "unverified_send");
        }
        if (!(error instanceof InformationAgentSentButUnrecordedError)) {
          // Ni un plafond (limite, pas une erreur d'API), ni un 429 ne comptent comme erreurs consécutives.
          if (error instanceof AdminDailyApprovalCapError) {
            skip("approval_cap");
            await deps.record("skip", runId, { code: "approval_cap", saleId: candidate.saleId });
            break;
          }
          // Refus du garde, pilote coupé ou vente masquée au moment de l'envoi : une décision, jamais une erreur d'API.
          const refusal =
            error instanceof InformationAgentSaleHiddenError
              ? "sale_hidden"
              : error instanceof AutopilotSendRefusedError
                ? error.refusal
                : null;
          if (refusal) {
            skip("send_refused");
            await deps.record("skip", runId, {
              code: "send_refused",
              reason: refusal,
              saleId: candidate.saleId,
            });
            // Type fermé entre le brouillon et l'envoi : les candidats des autres types gardent leur tour.
            if (isRecipientTypeClosedRefusal(refusal)) continue;
            break;
          }
          const rateLimited = error instanceof ResendRejectedError && error.status === 429;
          await deps.record("send_error", runId, {
            status: rateLimited ? 429 : 500,
            saleId: candidate.saleId,
          });
          skip(rateLimited ? "rate_limited" : "send_error");
          break;
        }
        // Accepté par le fournisseur, enregistrement incomplet : le message est parti, il compte comme envoyé.
      }
      // Le message est parti : une panne du journal ne le remet pas en cause (résumé partiel, voir plus bas).
      summary.sent += 1;
      await deps.record("sent", runId, { saleId: candidate.saleId, missionId: draft.missionId });
      break;
    }

    await deps.record("run", runId, {
      mode: settings.mode,
      ...onDemandDetails,
      ...(summary.stoppedByTimeBudget ? { stopped_by_time_budget: true } : {}),
      examined: summary.examined,
      prepared: summary.prepared,
      would_send: summary.wouldSend,
      sent: summary.sent,
      ...Object.fromEntries(
        Object.entries(summary.skipped).map(([code, n]) => [`skip_${code}`, n]),
      ),
      ...Object.fromEntries(
        Object.entries(summary.errors).map(([code, n]) => [`error_${code}`, n]),
      ),
    });
    const hasErrors = Object.keys(summary.errors).length > 0;
    // Alerte d'avertissement : ouverte par un passage en erreur, refermée par un passage sans erreur.
    await deps.warning("run_errors", hasErrors);
    return finish("ran", hasErrors ? "run_errors" : backlog ? "simulated_backlog" : null);
  } catch (error) {
    // Jamais d'exception après un envoi : le résumé partiel suffit, le passage suivant reprend.
    if (summary.sent > 0) return finish("ran", "partial_after_send");
    throw error;
  } finally {
    await deps.releaseLease(lease.token);
  }
}
