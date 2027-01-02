/**
 * Règles du pilote automatique de l'agent d'information. MODULE PUR : aucun accès réseau, base ni horloge
 * (l'heure et le hasard sont des arguments). Sa table de cas est la matrice de tests
 * (`autopilot-rules.test.ts`, `information-agent-autopilot.scenarios.test.ts`).
 *
 * Périmètre : le pilote n'écrit qu'à un destinataire d'un type ouvert (`AutopilotSettings.recipientTypes` ; par
 * défaut, l'avocat poursuivant seul) : un professionnel dont l'adresse figure dans l'annonce de la vente
 * (`source_kind = sale_listing`), un avocat dont l'agent a retrouvé l'adresse (`allowSearchedAddresses`, fermé par
 * défaut) ou, si aucun professionnel n'est connu, le greffe du référentiel (`court_registry`). Messagerie grand public :
 * seulement un professionnel nommé (`autopilotNamedProfessional`). Adresse saisie par l'équipe ou lue dans un annuaire :
 * validation manuelle uniquement. Aucune relance.
 */
import { INFORMATION_AGENT_REPLY_PAUSE_DAYS } from "@/lib/information-agent-compliance";
import { isConsumerMailAddress } from "@/lib/information-agent/address-hygiene";
import { isInformationAgentSearchedSourceKind } from "@/lib/information-agent/contact-resolution";
import {
  informationAgentCapStructure,
  sharedMailDomainOf,
  type InformationAgentCapStructure,
} from "@/lib/information-agent/contact-structure";
import { INFORMATION_AGENT_COURT_REGISTRY_FALLBACK } from "@/lib/information-agent/court-registry-fallback";
import { isInformationAgentOperatorContact } from "@/lib/information-agent/listing-contacts";
import { personIdentityKeys } from "@/lib/information-agent/opposition-keys";
import { isWithinAutopilotSendWindow } from "@/lib/information-agent/paris-time";
import {
  isInformationAgentQuestionAudience,
  type InformationAgentQuestionAudience,
} from "@/lib/information-agent/recipient-questions";
import { startOfParisDay } from "@/lib/paris-time";

/**
 * Type d'un destinataire vu par le pilote : son audience, ou le greffe du référentiel, que son origine désigne
 * (l'audience d'un greffe est `other`).
 */
export type AutopilotContactType = InformationAgentQuestionAudience | "court_registry";

/**
 * Types de destinataires que l'administrateur peut ouvrir au pilote, dans l'ordre de l'écran. Un contact au rôle non
 * établi (`other`) n'en est pas un : rien ne dit qu'il est un professionnel, il se contacte à la main, après relecture.
 * RÈGLE LIÉE : mêmes valeurs dans la migration 20270105002500 (contrainte et deux fonctions).
 */
export const AUTOPILOT_RECIPIENT_TYPES = [
  "lawyer",
  "notary",
  "state_service",
  "judicial_officer",
  "sale_organizer",
  "court_registry",
] as const satisfies readonly AutopilotContactType[];
export type AutopilotRecipientType = (typeof AUTOPILOT_RECIPIENT_TYPES)[number];

export function isAutopilotRecipientType(value: unknown): value is AutopilotRecipientType {
  return (AUTOPILOT_RECIPIENT_TYPES as readonly unknown[]).includes(value);
}

export type AutopilotMode = "off" | "simulation" | "live";

export type AutopilotSettings = {
  mode: AutopilotMode;
  actingAdminId: string | null;
  capTotalOverride: number | null;
  allowLicitorDecoded: boolean;
  /** Adresses d'avocats retrouvées par l'agent : recherche et envoi. */
  allowSearchedAddresses: boolean;
  /** Types de destinataires ouverts au pilote ; l'avocat poursuivant l'est toujours (contrainte de la base). */
  recipientTypes: readonly AutopilotRecipientType[];
  /** Verrou du lot 3 : faux tant qu'une migration du lot 3 ne l'a pas levé. Le mode réel est alors impossible. */
  liveAllowed: boolean;
  /**
   * Lu pour l'écran seulement : la règle de l'article 14 s'applique toujours (J9, décision du 14/11/2026). La base
   * refuse « faux » depuis 20261119100810 ; une valeur fausse plus ancienne n'a aucun effet sur le pilote.
   */
  art14RuleEnabled: boolean;
  art14MaxAgeDays: number;
  aipdAttestedAt: string | null;
  aipdVersion: string | null;
  simulationStartedAt: string | null;
  pausedUntil: string | null;
  /** Cause de la pause technique en cours ; elle dure jusqu'à une reprise constatée par la base, pas à `pausedUntil`. */
  technicalPauseReason: string | null;
  autoStoppedAt: string | null;
  autoStopReason: string | null;
};

export type AutopilotWeekStats = {
  week: number;
  sent: number;
  complaints: number;
  permanent_bounces: number;
};

/** Compteurs lus en base (`information_agent_autopilot_stats`), manuels inclus dans les totaux du jour. */
export type AutopilotStats = {
  sentTodayTotal: number;
  sentLastHourTotal: number;
  lastSendAt: string | null;
  todayByDomain: Record<string, number>;
  weekByDomain: Record<string, number>;
  todayByCourt: Record<string, number>;
  /**
   * Envois du jour et des 7 derniers jours par structure, quand ce n'est pas le domaine
   * (`informationAgentCapStructure`) : office, boîte ou tribunal. Comptés par l'application
   * (`sharedStructureCounts`), pas par la fonction SQL. Jamais journalisés.
   */
  todayBySharedStructure: Record<string, number>;
  weekBySharedStructure: Record<string, number>;
  /** Envois du jour par type de destinataire, lus avec les comptes par structure. Manuels inclus. */
  todayByRecipientType: Record<string, number>;
  /**
   * Faux tant que ces comptes n'ont pas été lus en entier (compteurs SQL seuls, ou trop de missions à lire) : le
   * pilote n'écrit alors à aucune adresse d'un domaine partagé ou grand public ni à aucun autre destinataire qu'un
   * avocat, et l'écran d'administration le signale.
   */
  sharedStructureCountsComplete: boolean;
  recentDomains: string[];
  firstAutopilotSendAt: string | null;
  autopilotTotal: number;
  first100Complaints: number;
  first30PermanentBounces: number;
  matureTotal: number;
  maturePermanentBounces: number;
  last24hSent: number;
  last24hDelayed: number;
  last24hDelivered: number;
  last24hFailed: number;
  complaints14d: number;
  sent14d: number;
  oppositions14d: number;
  weeks: AutopilotWeekStats[];
  consecutiveApiErrors: number;
  rejected7d: number;
  unverifiedOpen: number;
  stuckSending: number;
  manualRealSends: number;
  manualComplaints: number;
  manualPermanentBounces: number;
  wouldSendDays: number;
  /**
   * Jours (Paris) depuis le début de la simulation avec au moins un envoi simulé d'un passage planifié (pas d'un
   * passage lancé à la main) ET aucun passage en erreur (`error_<code>` dans le journal d'un passage, quel qu'il
   * soit) : les seuls qui comptent pour la porte du mode réel.
   */
  cleanSimulationDays: number;
  anomaliesSinceSimulation: number;
};

const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const record = (value: unknown): Record<string, number> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).map(([key, count]) => [key, num(count)]))
    : {};

export function parseAutopilotStats(raw: unknown): AutopilotStats {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    sentTodayTotal: num(r.sent_today_total),
    sentLastHourTotal: num(r.sent_last_hour_total),
    lastSendAt: typeof r.last_send_at === "string" ? r.last_send_at : null,
    todayByDomain: record(r.today_by_domain),
    weekByDomain: record(r.week_by_domain),
    todayByCourt: record(r.today_by_court),
    // Absents de la fonction SQL : remplis par `loadAutopilotStats` (lecture des missions envoyées).
    todayBySharedStructure: record(r.today_by_shared_structure),
    weekBySharedStructure: record(r.week_by_shared_structure),
    todayByRecipientType: record(r.today_by_recipient_type),
    sharedStructureCountsComplete: r.shared_structure_counts_complete === true,
    recentDomains: Array.isArray(r.recent_domains)
      ? r.recent_domains.filter((item): item is string => typeof item === "string")
      : [],
    firstAutopilotSendAt:
      typeof r.first_autopilot_send_at === "string" ? r.first_autopilot_send_at : null,
    autopilotTotal: num(r.autopilot_total),
    first100Complaints: num(r.first100_complaints),
    first30PermanentBounces: num(r.first30_permanent_bounces),
    matureTotal: num(r.mature_total),
    maturePermanentBounces: num(r.mature_permanent_bounces),
    last24hSent: num(r.last24h_sent),
    last24hDelayed: num(r.last24h_delayed),
    last24hDelivered: num(r.last24h_delivered),
    last24hFailed: num(r.last24h_failed),
    complaints14d: num(r.complaints_14d),
    sent14d: num(r.sent_14d),
    oppositions14d: num(r.oppositions_14d),
    weeks: Array.isArray(r.weeks)
      ? (r.weeks as Array<Record<string, unknown>>).map((week) => ({
          week: num(week.week),
          sent: num(week.sent),
          complaints: num(week.complaints),
          permanent_bounces: num(week.permanent_bounces),
        }))
      : [],
    consecutiveApiErrors: num(r.consecutive_api_errors),
    rejected7d: num(r.rejected_7d),
    unverifiedOpen: num(r.unverified_open),
    stuckSending: num(r.stuck_sending),
    manualRealSends: num(r.manual_real_sends),
    manualComplaints: num(r.manual_complaints),
    manualPermanentBounces: num(r.manual_permanent_bounces),
    wouldSendDays: num(r.would_send_days),
    // Absent avant 20261119100820 : 0, la porte reste fermée.
    cleanSimulationDays: num(r.clean_simulation_days),
    anomaliesSinceSimulation: num(r.anomalies_since_simulation),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Plafonds
// ---------------------------------------------------------------------------------------------------------
/** Plafonds par phase (jour, heure) : semaine 1 à 4, puis croisière. */
export const AUTOPILOT_PHASES = [
  { index: 1, label: "semaine 1", dayCap: 5, hourCap: 3 },
  { index: 2, label: "semaine 2", dayCap: 10, hourCap: 12 },
  { index: 3, label: "semaine 3", dayCap: 20, hourCap: 12 },
  { index: 4, label: "semaine 4", dayCap: 30, hourCap: 12 },
  { index: 5, label: "croisière", dayCap: 40, hourCap: 12 },
] as const;
/** Les phases vont plus haut : ces envois partagent le quota quotidien d'emails du site avec les alertes des clients. */
export const AUTOPILOT_HARD_DAY_CAP = 20;
const AUTOPILOT_HARD_HOUR_CAP = 12;
/**
 * Plafond par STRUCTURE (cabinet, office notarial, service de l'État) : 1 envoi par jour, 2 par semaine.
 * Sur un domaine propre, la structure est le domaine (comportement inchangé). Sur un domaine partagé par
 * toute une profession (`notaires.fr`, `gouv.fr`), un plafond par domaine bloquerait la profession entière :
 * la structure est l'office (code) ou, sans code, la boîte elle-même.
 */
export const AUTOPILOT_STRUCTURE_DAY_CAP = 1;
export const AUTOPILOT_STRUCTURE_WEEK_CAP = 2;
/** Plafond bas du domaine partagé lui-même, toutes structures confondues (valeur de départ du 11/11/2026). */
export const AUTOPILOT_SHARED_DOMAIN_DAY_CAP = 3;
/** Plafond du jour de chaque type de destinataire autre que l'avocat, pris dans le plafond global. */
export const AUTOPILOT_RECIPIENT_TYPE_DAY_CAP = 3;
/** Messages à un même greffe sur 7 jours glissants, manuels compris. RÈGLE LIÉE : migration 20270105003420. */
const AUTOPILOT_COURT_REGISTRY_WEEK_CAP = 1;
const AUTOPILOT_COURT_DAY_CAP = 3;
const AUTOPILOT_MIN_GAP_MS = 2 * 60_000;
const AUTOPILOT_MAX_GAP_MS = 12 * 60_000;
const WEEK_MS = 7 * 86_400_000;

/** Semaines relues pour juger une semaine : la semaine elle-même et les trois d'avant. */
const AUTOPILOT_RECENT_WEEKS = 4;
const AUTOPILOT_MAX_BOUNCE_RATE = 0.03;
/** Envois en dessous desquels un taux de rebonds ne se calcule pas : un seul rebond y dépasserait déjà 3 %. */
const AUTOPILOT_MIN_SENDS_FOR_RATE = 34;

/**
 * Rebonds définitifs d'une semaine trop nombreux pour monter. Le taux se calcule sur cette semaine et, tant qu'il n'y
 * a pas assez d'envois, sur les précédentes (quatre semaines au plus). Un rebond isolé ne suffit jamais.
 */
function hasTooManyBounces(week: number, byWeek: ReadonlyMap<number, AutopilotWeekStats>): boolean {
  let sent = 0;
  let bounces = 0;
  for (
    let recent = week;
    recent > week - AUTOPILOT_RECENT_WEEKS && sent < AUTOPILOT_MIN_SENDS_FOR_RATE;
    recent -= 1
  ) {
    sent += byWeek.get(recent)?.sent ?? 0;
    bounces += byWeek.get(recent)?.permanent_bounces ?? 0;
  }
  return bounces > 1 && bounces / sent >= AUTOPILOT_MAX_BOUNCE_RATE;
}

/**
 * Phase du pilote, rejouée semaine par semaine depuis la date du premier envoi réel :
 * - une semaine terminée sans excès de rebonds fait monter d'une phase ; sinon la phase attend, et la semaine suivante
 *   est jugée à son tour ;
 * - une plainte ramène à la première phase ; la montée ne reprend qu'après quatre semaines d'envois sans plainte. Elle
 *   compte dans la semaine de l'envoi visé (`weeks` de `information_agent_autopilot_stats`), pas dans celle où elle
 *   arrive ;
 * - une semaine sans envoi ne prouve rien : elle ne fait pas monter et ne compte pas parmi ces quatre semaines.
 */
export function autopilotPhase(
  firstSendAt: string | null,
  weeks: readonly AutopilotWeekStats[],
  now: Date,
): (typeof AUTOPILOT_PHASES)[number] {
  const first = firstSendAt ? Date.parse(firstSendAt) : NaN;
  if (!Number.isFinite(first)) return AUTOPILOT_PHASES[0];
  const byWeek = new Map(weeks.map((week) => [week.week, week]));
  const current = Math.floor((now.getTime() - first) / WEEK_MS);
  let index = 0;
  /** Semaines d'envois terminées sans plainte, depuis la dernière plainte. */
  let quietWeeks = Infinity;
  for (let week = 0; week <= current; week += 1) {
    const { sent = 0, complaints = 0 } = byWeek.get(week) ?? {};
    if (complaints > 0) {
      quietWeeks = 0;
      index = 0;
    } else if (week < current && sent > 0) {
      quietWeeks += 1;
      if (quietWeeks >= AUTOPILOT_RECENT_WEEKS && !hasTooManyBounces(week, byWeek)) {
        index = Math.min(index + 1, AUTOPILOT_PHASES.length - 1);
      }
    }
  }
  return AUTOPILOT_PHASES[index]!;
}

export type AutopilotCaps = {
  dayCap: number;
  hourCap: number;
  phase: (typeof AUTOPILOT_PHASES)[number];
};

/** Plafonds effectifs : le minimum entre la phase, le réglage, l'environnement et le plafond dur. */
export function autopilotCaps(
  stats: Pick<AutopilotStats, "firstAutopilotSendAt" | "weeks">,
  settings: Pick<AutopilotSettings, "capTotalOverride">,
  env: Readonly<Record<string, string | undefined>>,
  now: Date,
): AutopilotCaps {
  const phase = autopilotPhase(stats.firstAutopilotSendAt, stats.weeks, now);
  const envCap = Number(env.INFORMATION_AGENT_AUTOPILOT_DAILY_CAP);
  const dayCap = Math.min(
    phase.dayCap,
    settings.capTotalOverride ?? Infinity,
    Number.isInteger(envCap) && envCap > 0 ? envCap : Infinity,
    AUTOPILOT_HARD_DAY_CAP,
  );
  return { dayCap, hourCap: Math.min(phase.hourCap, AUTOPILOT_HARD_HOUR_CAP), phase };
}

export type AutopilotBudgetDecision =
  | { ok: true }
  | { ok: false; scope: "run" | "candidate"; code: string };

/** Destinataire d'un envoi, tel que les plafonds le comptent. */
export type AutopilotBudgetRecipient = {
  recipientType: AutopilotContactType;
  domain: string | null;
  /** Unité de plafond du destinataire (`informationAgentCapStructure`) ; obligatoire si ce n'est pas le domaine. */
  structure?: InformationAgentCapStructure | null;
  court: string | null;
};

/**
 * Peut-on envoyer maintenant ? `random` ∈ [0, 1[ tire l'intervalle de 2 à 12 minutes depuis le dernier envoi.
 * Les codes de portée « run » arrêtent le passage ; ceux de portée « candidate » écartent seulement ce candidat.
 */
export function autopilotBudgetDecision({
  stats,
  caps,
  now,
  random,
  ...recipient
}: AutopilotBudgetRecipient & {
  stats: AutopilotStats;
  caps: AutopilotCaps;
  now: Date;
  random: number;
}): AutopilotBudgetDecision {
  if (stats.sentTodayTotal >= caps.dayCap) return { ok: false, scope: "run", code: "cap_reached" };
  if (stats.sentLastHourTotal >= caps.hourCap) return { ok: false, scope: "run", code: "hour_cap" };
  const last = stats.lastSendAt ? Date.parse(stats.lastSendAt) : NaN;
  const gap = AUTOPILOT_MIN_GAP_MS + random * (AUTOPILOT_MAX_GAP_MS - AUTOPILOT_MIN_GAP_MS);
  if (Number.isFinite(last) && now.getTime() - last < gap) {
    return { ok: false, scope: "run", code: "interval" };
  }
  const code = autopilotRecipientBudgetRefusal(stats, recipient);
  return code ? { ok: false, scope: "candidate", code } : { ok: true };
}

/** Plafonds propres au destinataire : domaine ou structure, type, tribunal. Nul : aucun n'est atteint. */
export function autopilotRecipientBudgetRefusal(
  stats: AutopilotStats,
  { recipientType, domain, structure = null, court }: AutopilotBudgetRecipient,
): string | null {
  if (recipientType !== "lawyer") {
    if (!stats.sharedStructureCountsComplete) return "recipient_type_count_incomplete";
    if ((stats.todayByRecipientType[recipientType] ?? 0) >= AUTOPILOT_RECIPIENT_TYPE_DAY_CAP) {
      return "recipient_type_cap";
    }
  }
  if (recipientType === "court_registry") {
    // Tous les greffes partagent un domaine : seul leur tribunal les distingue.
    if (!structure?.key.startsWith("court|")) return "structure_unknown";
    if ((stats.weekBySharedStructure[structure.key] ?? 0) >= AUTOPILOT_COURT_REGISTRY_WEEK_CAP) {
      return "court_registry_week_cap";
    }
  } else if (domain) {
    const sharedDomain = sharedMailDomainOf(domain);
    // Une messagerie grand public n'est pas une structure : ni plafond ni espacement par domaine.
    const consumer = isConsumerMailAddress(domain);
    if (sharedDomain) {
      const sharedToday = Object.entries(stats.todayByDomain).reduce(
        (total, [sent, count]) =>
          sharedMailDomainOf(sent) === sharedDomain ? total + count : total,
        0,
      );
      if (sharedToday >= AUTOPILOT_SHARED_DOMAIN_DAY_CAP) return "shared_domain_cap";
    }
    if (sharedDomain || consumer) {
      if (!stats.sharedStructureCountsComplete) return "structure_count_incomplete";
      // Sans unité de plafond, la structure ne peut pas être comptée : le candidat est écarté.
      if (
        !structure ||
        structure.sharedDomain !== sharedDomain ||
        structure.key.startsWith("domain|")
      ) {
        return "structure_unknown";
      }
      if (
        (stats.todayBySharedStructure[structure.key] ?? 0) >= AUTOPILOT_STRUCTURE_DAY_CAP ||
        (stats.weekBySharedStructure[structure.key] ?? 0) >= AUTOPILOT_STRUCTURE_WEEK_CAP
      ) {
        return "structure_cap";
      }
    } else if (
      // Domaine propre : la structure est le domaine.
      (stats.todayByDomain[domain] ?? 0) >= AUTOPILOT_STRUCTURE_DAY_CAP ||
      (stats.weekByDomain[domain] ?? 0) >= AUTOPILOT_STRUCTURE_WEEK_CAP
    ) {
      return "domain_cap";
    }
    if (!consumer && stats.recentDomains.includes(domain)) return "domain_spacing";
  }
  return court && (stats.todayByCourt[court] ?? 0) >= AUTOPILOT_COURT_DAY_CAP ? "court_cap" : null;
}

export type SharedStructureCounts = Pick<
  AutopilotStats,
  | "todayBySharedStructure"
  | "weekBySharedStructure"
  | "todayByRecipientType"
  | "sharedStructureCountsComplete"
>;

/** Envoi déjà compté (mission approuvée et non échouée), vu par les compteurs des structures et des types. */
export type AutopilotSharedSend = {
  recipientEmail: string;
  officeCode: string | null;
  /** Tribunal d'une demande au greffe ; nul pour tout autre destinataire. */
  courtRegistryCode?: string | null;
  approvedAt: string;
  /** Type du destinataire (`autopilotRecipientType`) ; nul : inconnu, compté pour aucun type. */
  recipientType: AutopilotContactType | null;
};

/**
 * Envois du jour (heure de Paris) et des 7 derniers jours par structure, quand ce n'est pas le domaine.
 * Les envois vers un domaine propre sont déjà comptés par domaine (fonction SQL) : ils n'entrent ici que dans le
 * compte du jour par type de destinataire.
 */
export function sharedStructureCounts(
  sends: readonly AutopilotSharedSend[],
  now: Date,
): SharedStructureCounts {
  const dayStart = startOfParisDay(now).getTime();
  const weekStart = now.getTime() - WEEK_MS;
  const todayBySharedStructure: Record<string, number> = {};
  const weekBySharedStructure: Record<string, number> = {};
  const todayByRecipientType: Record<string, number> = {};
  const add = (counts: Record<string, number>, key: string) => {
    counts[key] = (counts[key] ?? 0) + 1;
  };
  for (const send of sends) {
    const at = Date.parse(send.approvedAt);
    if (!Number.isFinite(at) || at > now.getTime()) continue;
    if (send.recipientType && at >= dayStart) add(todayByRecipientType, send.recipientType);
    const structure = informationAgentCapStructure({
      email: send.recipientEmail,
      officeCode: send.officeCode,
      courtRegistryCode: send.courtRegistryCode,
    });
    if (structure.key.startsWith("domain|")) continue;
    if (at >= weekStart) add(weekBySharedStructure, structure.key);
    if (at >= dayStart) add(todayBySharedStructure, structure.key);
  }
  return {
    todayBySharedStructure,
    weekBySharedStructure,
    todayByRecipientType,
    sharedStructureCountsComplete: true,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Passage
// ---------------------------------------------------------------------------------------------------------
export type AutopilotRunGate = { ok: true } | { ok: false; code: string };

/** Au plus un passage lancé à la main toutes les 10 minutes (journal : événement `run` avec `manual`). */
export const AUTOPILOT_ON_DEMAND_COOLDOWN_MS = 10 * 60_000;

/**
 * Marque d'un passage lancé à la main dans le détail de ses événements `run` (trace de début et de fin). Seule
 * définition : l'exécuteur l'écrit ; `lastOnDemandAutopilotRunAt` (délai entre deux passages à la main) et
 * `loadLastAutopilotRunAt` (« Dernier passage planifié », alerte du pilote muet) la lisent. RÈGLE LIÉE :
 * `clean_simulation_days` de `information_agent_autopilot_stats` (migration 20261119100820) écarte par
 * `details ->> 'manual' = 'true'` les envois simulés d'un passage qui la porte ; les deux changent ensemble.
 */
export const AUTOPILOT_MANUAL_RUN_MARK = { manual: true } as const;

/** Pourquoi le pilote ne travaille pas, quelle que soit l'heure ; nul s'il est en marche. */
export function autopilotSuspension(
  settings: AutopilotSettings,
  now: Date,
): "disabled" | "auto_stopped" | "paused" | null {
  if (settings.mode === "off") return "disabled";
  if (settings.autoStoppedAt) return "auto_stopped";
  if (settings.pausedUntil && Date.parse(settings.pausedUntil) > now.getTime()) return "paused";
  return null;
}

/**
 * Garde de tête de passage : mode, arrêt, pause, plage horaire. Un passage lancé à la main par un administrateur
 * (`onDemand`) n'existe qu'en simulation (`not_simulation` sinon, réel compris) et seule la plage horaire ne
 * l'arrête pas : il n'envoie jamais rien.
 */
export function autopilotRunGate(
  settings: AutopilotSettings,
  now: Date,
  { onDemand = false }: { onDemand?: boolean } = {},
): AutopilotRunGate {
  if (onDemand && settings.mode !== "simulation") return { ok: false, code: "not_simulation" };
  const suspension = autopilotSuspension(settings, now);
  if (suspension) return { ok: false, code: suspension };
  if (!onDemand && !isWithinAutopilotSendWindow(now)) return { ok: false, code: "outside_window" };
  return { ok: true };
}

/**
 * Horaire de la tâche pg_cron du pilote : toutes les 10 minutes, aux minutes 3, 13, 23… 53. RÈGLE LIÉE : horaire de
 * `immojudis-information-agent-autopilot` (migration 20270104235900) ; les deux changent ensemble,
 * `autopilot-rules.test.ts` le vérifie.
 */
const AUTOPILOT_RUN_EVERY_MINUTES = 10;
const AUTOPILOT_RUN_MINUTE = 3;
/**
 * Au-delà de deux semaines sans passage possible (pause la plus longue : 7 jours), on ne cherche plus : ni le
 * prochain passage, ni la plage ouverte depuis le dernier.
 */
const NEXT_RUN_HORIZON_MS = 14 * 86_400_000;

/**
 * Prochain passage planifié que la garde de tête laisserait travailler : première minute de la tâche à partir de
 * `now`, dans la plage d'envoi et hors pause. Nul quand le pilote est éteint ou arrêté automatiquement : aucun
 * passage n'aura lieu avant une action d'un administrateur. Ne dit rien d'une panne de la planification elle-même.
 */
export function nextAutopilotRunAt(settings: AutopilotSettings, now: Date): Date | null {
  const step = AUTOPILOT_RUN_EVERY_MINUTES * 60_000;
  const offset = AUTOPILOT_RUN_MINUTE * 60_000;
  const end = now.getTime() + NEXT_RUN_HORIZON_MS;
  for (let at = Math.ceil((now.getTime() - offset) / step) * step + offset; at <= end; at += step) {
    const gate = autopilotRunGate(settings, new Date(at));
    if (gate.ok) return new Date(at);
    if (gate.code === "disabled" || gate.code === "auto_stopped") return null;
  }
  return null;
}

/**
 * Plage ouverte cumulée au-delà de laquelle le pilote est dit muet (alerte `information_agent.autopilot.silent`) :
 * quatre créneaux de 10 minutes sans passage planifié.
 */
export const AUTOPILOT_SILENT_AFTER_MINUTES = 40;

/**
 * État du pilote pour l'alerte `information_agent.autopilot.silent` :
 * - `silent` (l'alerte s'ouvre ou reste ouverte) : la garde laisse travailler la tâche planifiée et 40 minutes de
 *   plage ouverte se sont CUMULÉES depuis le dernier passage planifié, nuits, pause de midi et jours fériés exclus ;
 * - `active` (l'alerte se referme) : un passage planifié a eu lieu depuis, ou la garde est fermée pour une autre
 *   raison que l'horaire (pilote éteint, arrêté automatiquement, en pause) ;
 * - `unknown` (rien n'est écrit) : plage fermée. Le pilote ne doit pas passer, son silence ne dit rien : l'alerte
 *   garde son état au lieu de se dire résolue chaque midi et chaque soir.
 * La plage ouverte est celle de la garde du passage lui-même (`autopilotRunGate` : mode, arrêt, pause, plage d'envoi
 * à l'heure de Paris, changements d'heure compris), créneau par créneau. Elle se compte depuis le dernier passage
 * PLANIFIÉ (`loadLastAutopilotRunAt`, qui écarte par `AUTOPILOT_MANUAL_RUN_MARK` les passages lancés à la main : un
 * clic dans l'administration ne fait pas taire l'alerte), ou depuis la mise en route de la simulation
 * (`simulationStartedAt`, posé à la mise en route et à la réactivation) si elle est plus récente : les réglages ne
 * disent pas autrement depuis quand le mode est actif.
 */
export type AutopilotSilenceState = "silent" | "active" | "unknown";

export function autopilotSilence(
  settings: AutopilotSettings,
  lastScheduledRunAt: string | null,
  now: Date,
): AutopilotSilenceState {
  const gate = autopilotRunGate(settings, now);
  if (!gate.ok) return gate.code === "outside_window" ? "unknown" : "active";
  const at = now.getTime();
  const since = Math.max(
    at - NEXT_RUN_HORIZON_MS,
    ...[lastScheduledRunAt, settings.simulationStartedAt]
      .map((value) => (value ? Date.parse(value) : Number.NaN))
      .filter(Number.isFinite),
  );
  const threshold = AUTOPILOT_SILENT_AFTER_MINUTES * 60_000;
  const step = AUTOPILOT_RUN_EVERY_MINUTES * 60_000;
  // Du créneau en cours vers le passé, jusqu'au seuil. Créneaux de 10 minutes rondes, et non minutes de la tâche : la
  // plage d'envoi s'ouvre et se ferme sur eux.
  let open = 0;
  for (
    let slot = Math.floor(at / step) * step;
    slot + step > since && open < threshold;
    slot -= step
  ) {
    if (autopilotRunGate(settings, new Date(slot)).ok) {
      open += Math.max(0, Math.min(slot + step, at) - Math.max(slot, since));
    }
  }
  return open >= threshold ? "silent" : "active";
}

/**
 * Brouillons simulés en attente de validation (« Prêtes à valider ») au plus : à ce nombre, la simulation ne prépare
 * plus de brouillon. Une vente déjà simulée n'est plus reprise par la sélection, sans plafond ils s'accumuleraient
 * (jusqu'à 5 par passage, 27 passages par jour). 10 : l'écran les montre tous, c'est le plafond d'une journée de
 * la phase 2 du mode réel, et plus de trois fois les 1 à 3 envois manuels prévus par jour.
 */
export const AUTOPILOT_MAX_PENDING_SIMULATED_DRAFTS = 10;

// ---------------------------------------------------------------------------------------------------------
// Candidat
// ---------------------------------------------------------------------------------------------------------
/** RÈGLE LIÉE : `is_too_soon` de la file `admin_information_agent_queue` (migration 20270105002700) ; un test le vérifie. */
export const AUTOPILOT_MIN_DAYS_BEFORE_SALE = 10;
/**
 * Délai d'information de l'article 14 : réglable de 1 à ce nombre de jours. 90 : décision du propriétaire du
 * 14/11/2026, contre l'avis de juridique-rgpd (art. 14.3.a RGPD : information au plus tard un mois après le relevé),
 * risque accepté par le propriétaire. RÈGLE LIÉE : contrainte `art14_max_age_days between 1 and 90` de
 * `information_agent_autopilot_settings` (migration 20261119100810) et borne du panneau d'administration.
 */
export const AUTOPILOT_ART14_MAX_DAYS = 90;
/**
 * En mode réel, délai de l'article 14 de 30 jours au plus (art. 14.3.a RGPD, relecture juridique du 23/11/2026) ;
 * les 90 jours ci-dessus ne valent plus qu'en simulation. RÈGLE LIÉE : contrainte
 * `information_agent_autopilot_settings_art14_live_max_days` (migration 20261209100200).
 */
export const AUTOPILOT_ART14_LIVE_MAX_DAYS = 30;

/**
 * Réglages lus par la règle de l'article 14 : le délai et, quand il est connu, le mode (en réel, 30 jours au plus).
 * Le mode est facultatif pour les appelants qui ne raisonnent que sur le délai (aperçus, tests de la règle).
 */
type Art14Settings = Pick<AutopilotSettings, "art14MaxAgeDays"> &
  Partial<Pick<AutopilotSettings, "mode">>;

/**
 * Délai de l'article 14 appliqué : le réglage enregistré, plafonné à 90 jours (une valeur plus ancienne peut dépasser)
 * et, en mode réel, à 30 jours (même borne que la contrainte de la base, défense en profondeur).
 */
export function effectiveArt14MaxAgeDays(settings: Art14Settings): number {
  const cap = settings.mode === "live" ? AUTOPILOT_ART14_LIVE_MAX_DAYS : AUTOPILOT_ART14_MAX_DAYS;
  return Math.min(settings.art14MaxAgeDays, cap);
}
const AUTOPILOT_ADDRESS_MAX_AGE_DAYS = 183;
/** Après une réponse qui ne ramène pas le délai (`reply-pause.ts`), sinon `INFORMATION_AGENT_REPLY_PAUSE_DAYS`. */
export const AUTOPILOT_LONG_REPLY_PAUSE_DAYS = 90;
const AUTOPILOT_SILENCE_PAUSE_DAYS = 183;
const AUTOPILOT_SILENCE_SENDS = 2;
const DAY_MS = 86_400_000;

function daysSince(iso: string | null, now: Date): number {
  return iso ? (now.getTime() - Date.parse(iso)) / DAY_MS : Infinity;
}

/** Fin de la pause après les réponses du destinataire : courte après la dernière, longue après la dernière qui la demande. */
export function replyPauseEnd({
  lastReplyAt,
  lastLongPauseReplyAt,
}: Pick<AutopilotCandidateFacts, "lastReplyAt" | "lastLongPauseReplyAt">): number {
  const end = (iso: string | null, days: number) => (iso ? Date.parse(iso) + days * DAY_MS : 0);
  return Math.max(
    end(lastReplyAt, INFORMATION_AGENT_REPLY_PAUSE_DAYS),
    end(lastLongPauseReplyAt, AUTOPILOT_LONG_REPLY_PAUSE_DAYS),
  );
}

/** Ce que le pilote sait d'un candidat avant de préparer son brouillon. */
export type AutopilotCandidateFacts = {
  /**
   * `sale_listing`, origine d'une adresse retrouvée par l'agent, ou `court_registry_fallback` pour un greffe ; autre
   * origine ou absente (null) : refusé.
   */
  sourceKind: string | null;
  /** Type du destinataire (`autopilotRecipientType`) ; nul : inconnu, refusé. */
  recipientType: AutopilotContactType | null;
  /** Le contact est choisi seul par le résolveur (confiance au moins moyenne, écart de 12 points). */
  selectedUnambiguously: boolean;
  identityComplete: boolean;
  addressHygieneIssue: string | null;
  consumerDomain: boolean;
  /** Nommé dans la rubrique de contact (`autopilotNamedProfessional`) ; lu pour une messagerie grand public. */
  namedProfessional: boolean;
  /** Adresse Licitor décodée par le pipeline. */
  licitorDecoded: boolean;
  addressObservedAt: string | null;
  /** Résolution MX/A : `no_mail` bloque, `unknown` (panne DNS) ne bloque pas. */
  mailDomain: "ok" | "no_mail" | "unknown";
  saleDate: string | null;
  hasUnpublishedGap: boolean;
  humanDraftExists: boolean;
  identityExcluded: boolean;
  /** Première collecte connue de l'adresse, toutes ventes confondues ; nulle (inconnue) : refus (art. 14). */
  contactFirstRecordedAt: string | null;
  alreadyInformed: boolean;
  lastReplyAt: string | null;
  /** Dernière réponse à une demande qui n'annonçait pas le délai court, ou qui portait une objection (`reply-pause.ts`). */
  lastLongPauseReplyAt: string | null;
  /** Envois précédents à la même identité depuis 6 mois, sans réponse. */
  silentSendsInSixMonths: number;
  /** Dernière demande restée sans réponse qui suivait déjà un silence (`metadata.follows_silence`). */
  lastSilenceAfterSilenceAt: string | null;
  lastSendAt: string | null;
};

export type AutopilotCandidateVerdict = { ok: true } | { ok: false; code: string };

/**
 * Type du destinataire d'un message : le greffe s'il vient du référentiel (`metadata.address_origin`), sinon l'audience
 * enregistrée avec la mission (`metadata.question_audience`), et l'avocat seulement si la mission l'a retenu comme tel
 * (`source_lawyer`). Nul pour toute autre combinaison.
 */
export function autopilotRecipientType(recipient: {
  recipientKind: string;
  questionAudience?: unknown;
  recipientOrigin?: unknown;
}): AutopilotContactType | null {
  if (recipient.recipientOrigin === INFORMATION_AGENT_COURT_REGISTRY_FALLBACK) {
    return "court_registry";
  }
  if (recipient.recipientKind === "source_lawyer") return "lawyer";
  const type = recipient.questionAudience;
  return recipient.recipientKind === "source_contact" &&
    isInformationAgentQuestionAudience(type) &&
    type !== "lawyer"
    ? type
    : null;
}

/**
 * Type d'un destinataire à qui le pilote pourrait écrire : nul quand seule la VENTE le désigne (« contact de
 * l'annonce » d'une vente notariale) et non le rôle du contact (`informationAgentRoleAudience`). `other` dit déjà que
 * le rôle n'est pas établi : il garde son propre motif de refus.
 */
export function autopilotEstablishedRecipientType({
  roleAudience,
  ...recipient
}: Parameters<typeof autopilotRecipientType>[0] & {
  roleAudience?: InformationAgentQuestionAudience | null;
}): AutopilotContactType | null {
  const type = autopilotRecipientType(recipient);
  return type === "lawyer" || type === "other" || type === "court_registry" || type === roleAudience
    ? type
    : null;
}

const RECIPIENT_TYPE_CLOSED = "recipient_type_closed_";

/**
 * Le pilote peut-il écrire à ce type de destinataire ? SEULE règle, appelée au tri de la file, à l'examen et à
 * l'envoi. Nul : oui ; sinon le code du type fermé (`recipient_type_closed_<type>`, toujours pour `other`) ou inconnu.
 */
export function autopilotRecipientTypeRefusal(
  recipientType: AutopilotContactType | null,
  settings: Pick<AutopilotSettings, "recipientTypes">,
): string | null {
  if (!recipientType) return "recipient_type_unknown";
  const opened: readonly AutopilotContactType[] = settings.recipientTypes;
  return opened.includes(recipientType) ? null : `${RECIPIENT_TYPE_CLOSED}${recipientType}`;
}

/** Refus d'un type fermé au pilote : il ne dit rien des candidats des autres types. */
export function isRecipientTypeClosedRefusal(code: string): boolean {
  return code.startsWith(RECIPIENT_TYPE_CLOSED);
}

/** Ce que l'annonce dit de l'adresse retenue, pour reconnaître la boîte d'une structure. */
export type AutopilotListedContact = {
  email: string;
  structureKind?: string | null;
  officeCode?: string | null;
  addressKind?: string | null;
  provenance: ReadonlyArray<{ kind: string; field: string }>;
};

/**
 * Structure identifiée, ou boîte de service, lue dans un champ fermé de la source (champ de contact de la vente, bloc
 * de contact structuré, adresse d'un opérateur connu), jamais dans un texte libre.
 */
export function isAutopilotServiceContact(contact: AutopilotListedContact): boolean {
  const closedField = contact.provenance.some(
    ({ kind, field }) =>
      kind === "sale_field" ||
      (kind === "source_block" &&
        (field.startsWith("source_property_features.") ||
          isInformationAgentOperatorContact(field, contact.email))),
  );
  return (
    closedField &&
    Boolean(contact.structureKind || contact.officeCode || contact.addressKind === "generic")
  );
}

/** Professions dont un membre nommé peut recevoir un message sur une messagerie grand public. */
const NAMED_PROFESSIONS: ReadonlySet<AutopilotContactType | null> = new Set([
  "lawyer",
  "notary",
  "judicial_officer",
]);

/**
 * Professionnel à qui le pilote peut écrire sur une messagerie grand public (gmail.com, orange.fr…) : avocat, notaire ou
 * commissaire de justice, reconnu à son nom (un SIREN ne nomme personne), quand la rubrique de contact de la vente donne
 * ce nom ET cette profession (`namedInContactField`, `contact-resolution.ts`).
 */
export function autopilotNamedProfessional(recipient: {
  recipientType: AutopilotContactType | null;
  identityKeys: readonly string[];
  namedInContactField: boolean;
}): boolean {
  return (
    recipient.namedInContactField &&
    NAMED_PROFESSIONS.has(recipient.recipientType) &&
    personIdentityKeys(recipient.identityKeys).some((key) => !key.startsWith("siren|"))
  );
}

/**
 * Identité suffisante pour écrire : une personne nommée (une clé de structure n'identifie pas un professionnel) ;
 * pour un avocat connu par un seul mot, un domaine propre qui porte ce mot (`lawyerFirmDomain`) ; pour un autre
 * destinataire, une structure ou une boîte de service (`isAutopilotServiceContact`). Un greffe est identifié par le référentiel.
 */
export function autopilotIdentityComplete(recipient: {
  recipientType: AutopilotContactType | null;
  identityKeys: readonly string[];
  serviceContact: boolean;
  firmDomain: string | null;
}): boolean {
  return (
    recipient.recipientType === "court_registry" ||
    personIdentityKeys(recipient.identityKeys).length > 0 ||
    (recipient.recipientType === "lawyer"
      ? recipient.firmDomain !== null
      : recipient.serviceContact)
  );
}

/** Sans date, le catalogue ne montre en général pas la vente, or les messages parlent de la fiche que le site publie. */
export function saleDateRefusal(
  saleDate: string | null,
  now: Date,
): "sale_undated" | "sale_too_soon" | null {
  const at = Date.parse(saleDate ?? "");
  if (!Number.isFinite(at)) return "sale_undated";
  return (at - now.getTime()) / DAY_MS < AUTOPILOT_MIN_DAYS_BEFORE_SALE ? "sale_too_soon" : null;
}

/**
 * Article 14 : une personne jamais informée (aucun envoi précédent à cette adresse ou à cette identité) ne peut
 * l'être que dans les `art14MaxAgeDays` jours (plafonnés à 90) qui suivent la première collecte de son adresse.
 * Sans cette date, la règle est invérifiable : refus. Toujours appliquée (J9, décision du 14/11/2026), quel que soit
 * `art14RuleEnabled`. Seule définition, pour la vérification complète et pour le tri de la file.
 */
export function autopilotArt14Refusal(
  facts: Pick<AutopilotCandidateFacts, "alreadyInformed" | "contactFirstRecordedAt">,
  settings: Art14Settings,
  now: Date,
): "art14_unknown" | "art14_window_expired" | null {
  if (facts.alreadyInformed) return null;
  const collected = Date.parse(facts.contactFirstRecordedAt ?? "");
  if (!Number.isFinite(collected)) return "art14_unknown";
  const days = (now.getTime() - collected) / DAY_MS;
  return days > effectiveArt14MaxAgeDays(settings) ? "art14_window_expired" : null;
}

/**
 * Identité, adresse et réglages d'origine (Licitor, recherche) : contrôles communs au tri de la file
 * (`autopilotQueueRefusal`) et à la
 * règle du destinataire (`autopilotRecipientRefusal`). Une adresse Licitor décodée n'est admise que si le réglage
 * l'ouvre, quel que soit le type. RÈGLE LIÉE : la politique de confidentialité annonce ces cas (« Envoi automatique »).
 */
function contactRefusal(
  facts: Pick<
    AutopilotCandidateFacts,
    | "identityComplete"
    | "addressHygieneIssue"
    | "consumerDomain"
    | "namedProfessional"
    | "licitorDecoded"
  > &
    Partial<Pick<AutopilotCandidateFacts, "sourceKind">>,
  settings: Pick<AutopilotSettings, "allowLicitorDecoded" | "allowSearchedAddresses">,
): string | null {
  if (!facts.identityComplete) return "identity_incomplete";
  if (facts.addressHygieneIssue) return "address_invalid";
  if (facts.consumerDomain && !facts.namedProfessional) return "consumer_domain";
  if (facts.licitorDecoded && !settings.allowLicitorDecoded) return "licitor_decoded_refused";
  return isInformationAgentSearchedSourceKind(facts.sourceKind) && !settings.allowSearchedAddresses
    ? "searched_address_refused"
    : null;
}

/**
 * Refus que la file permet de prononcer AVANT tout examen coûteux (opposition, relevé de l'adresse, DNS, pièces) :
 * données de l'annonce (identité et adresse du contact retenu, date de la vente) puis, quand le tri de la page
 * les a lues, brouillon d'un administrateur, première collecte de l'adresse et envois précédents. Un fait absent
 * (non lu) ne refuse jamais. Chaque refus rendu ici, `evaluateAutopilotCandidate` le prononcerait aussi (mêmes
 * prédicats) : la file n'écarte jamais un candidat que la vérification complète aurait admis. Le code peut différer
 * du premier motif de la vérification complète. L'ouverture du type du destinataire se contrôle après
 * (`autopilotRecipientTypeRefusal`), pour que le journal compte les ventes que seul un type fermé écarte.
 *
 * Article 14 : une date de première collecte absente ne refuse pas ici. L'examen la lit en entier et refuse
 * (`art14_unknown`) si elle reste inconnue.
 */
export function autopilotQueueRefusal(
  facts: Pick<
    AutopilotCandidateFacts,
    "identityComplete" | "consumerDomain" | "namedProfessional" | "licitorDecoded" | "saleDate"
  > &
    Partial<
      Pick<
        AutopilotCandidateFacts,
        "sourceKind" | "humanDraftExists" | "alreadyInformed" | "contactFirstRecordedAt"
      >
    >,
  settings: Pick<AutopilotSettings, "allowLicitorDecoded" | "allowSearchedAddresses"> &
    Art14Settings,
  now: Date,
): string | null {
  // La validité de l'adresse n'est pas lue ici : l'examen la contrôle.
  const contact = contactRefusal({ ...facts, addressHygieneIssue: null }, settings);
  if (contact) return contact;
  const date = saleDateRefusal(facts.saleDate, now);
  if (date) return date;
  if (facts.humanDraftExists) return "admin_draft_exists";
  if (facts.alreadyInformed === false && facts.contactFirstRecordedAt) {
    return autopilotArt14Refusal(
      { alreadyInformed: false, contactFirstRecordedAt: facts.contactFirstRecordedAt },
      settings,
      now,
    );
  }
  return null;
}

/**
 * Destinataire à qui aucun message automatique ne peut partir, quel que soit le message : origine de l'adresse,
 * identité, adresse, exclusions, puis type. Même règle pour les demandes du pilote (`evaluateAutopilotCandidate`) et pour le
 * remerciement (`isAutopilotRecipient`). L'ordre des contrôles fixe le motif journalisé. Le rythme des demandes
 * (article 14, pauses, date de la vente) n'en fait pas partie.
 */
export function autopilotRecipientRefusal(
  facts: Pick<
    AutopilotCandidateFacts,
    | "sourceKind"
    | "recipientType"
    | "identityComplete"
    | "addressHygieneIssue"
    | "consumerDomain"
    | "namedProfessional"
    | "licitorDecoded"
    | "addressObservedAt"
    | "identityExcluded"
  >,
  settings: Pick<
    AutopilotSettings,
    "allowLicitorDecoded" | "allowSearchedAddresses" | "recipientTypes"
  >,
  now: Date,
): string | null {
  const courtRegistry = facts.sourceKind === INFORMATION_AGENT_COURT_REGISTRY_FALLBACK;
  if (courtRegistry !== (facts.recipientType === "court_registry")) return "court_registry_refused";
  const searchedLawyer =
    facts.recipientType === "lawyer" && isInformationAgentSearchedSourceKind(facts.sourceKind);
  if (!courtRegistry && !searchedLawyer && facts.sourceKind !== "sale_listing") {
    return "source_not_sale_listing";
  }
  const contact = contactRefusal(facts, settings);
  if (contact) return contact;
  if (!(daysSince(facts.addressObservedAt, now) <= AUTOPILOT_ADDRESS_MAX_AGE_DAYS)) {
    return "address_stale";
  }
  if (facts.identityExcluded) return "identity_excluded";
  return autopilotRecipientTypeRefusal(facts.recipientType, settings);
}

export function evaluateAutopilotCandidate(
  facts: AutopilotCandidateFacts,
  settings: Pick<
    AutopilotSettings,
    "allowLicitorDecoded" | "allowSearchedAddresses" | "recipientTypes"
  > &
    Art14Settings,
  now: Date,
): AutopilotCandidateVerdict {
  const no = (code: string): AutopilotCandidateVerdict => ({ ok: false, code });
  const recipient = autopilotRecipientRefusal(facts, settings, now);
  if (recipient) return no(recipient);
  if (!facts.selectedUnambiguously) return no("contact_ambiguous");
  if (facts.mailDomain === "no_mail") return no("mx_invalid");
  const date = saleDateRefusal(facts.saleDate, now);
  if (date) return no(date);
  if (!facts.hasUnpublishedGap) return no("no_unpublished_gap");
  if (facts.humanDraftExists) return no("admin_draft_exists");
  // L'adresse de service d'un greffe n'est pas celle d'une personne : l'article 14 ne la vise pas.
  const art14 =
    facts.recipientType === "court_registry" ? null : autopilotArt14Refusal(facts, settings, now);
  if (art14) return no(art14);
  if (now.getTime() < replyPauseEnd(facts)) {
    return no("reply_pause");
  }
  if (
    (facts.silentSendsInSixMonths >= AUTOPILOT_SILENCE_SENDS &&
      daysSince(facts.lastSendAt, now) < AUTOPILOT_SILENCE_PAUSE_DAYS) ||
    // Six mois après la SECONDE : la première peut être sortie du compte.
    daysSince(facts.lastSilenceAfterSilenceAt, now) < AUTOPILOT_SILENCE_PAUSE_DAYS
  ) {
    return no("silence_pause");
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------
// Arrêt automatique
// ---------------------------------------------------------------------------------------------------------
export type AutopilotSafetyVerdict = {
  /** Arrêt complet (mode « off », alerte critique, réactivation manuelle seulement). */
  stop: { code: string } | null;
  /** Pause du pilote (le mode ne change pas). */
  pause: { code: string; hours: number } | null;
  /** Seuils d'alerte, à la moitié des seuils d'arrêt. */
  warnings: string[];
};

export function evaluateAutopilotSafety(stats: AutopilotStats): AutopilotSafetyVerdict {
  const warnings: string[] = [];
  let stop: string | null = null;
  // La première cause l'emporte : les causes techniques, qui ne font qu'une pause, restent évaluées en dernier.
  const stopWith = (code: string) => {
    stop ??= code;
  };

  if (stats.autopilotTotal <= 100 ? stats.first100Complaints >= 1 : stats.complaints14d >= 2) {
    stopWith(stats.autopilotTotal <= 100 ? "complaint" : "complaints_14d");
  }
  if (stats.first30PermanentBounces >= 3) stopWith("bounce_early");
  else if (stats.first30PermanentBounces >= 2) warnings.push("bounce_early");
  if (stats.matureTotal >= 100) {
    const rate = stats.maturePermanentBounces / stats.matureTotal;
    if (rate >= 0.03) stopWith("bounce_rate");
    else if (rate >= 0.015) warnings.push("bounce_rate");
  }
  if (stats.rejected7d >= 2) stopWith("policy_rejections");
  else if (stats.rejected7d >= 1) warnings.push("policy_rejections");
  if (stats.last24hSent >= 20) {
    const delivered = stats.last24hDelivered / stats.last24hSent;
    if (delivered < 0.95) stopWith("delivery_rate");
    else if (delivered < 0.975) warnings.push("delivery_rate");
  }
  if (stats.oppositions14d >= 3 && stats.oppositions14d / Math.max(stats.sent14d, 1) >= 0.06) {
    stopWith("oppositions");
  } else if (
    stats.oppositions14d >= 2 &&
    stats.oppositions14d / Math.max(stats.sent14d, 1) >= 0.03
  ) {
    warnings.push("oppositions");
  }
  if (stats.consecutiveApiErrors >= 3) stopWith("api_errors");
  else if (stats.consecutiveApiErrors >= 2) warnings.push("api_errors");
  if (stats.unverifiedOpen >= 1) stopWith("unverified_send");
  if (stats.last24hFailed >= 1) stopWith("email_failed");

  const delayedShare = stats.last24hSent >= 5 ? stats.last24hDelayed / stats.last24hSent : 0;
  const pause = delayedShare >= 0.2 ? { code: "delayed_24h", hours: 24 } : null;
  if (!pause && delayedShare >= 0.1) warnings.push("delayed_24h");
  return { stop: stop ? { code: stop } : null, pause, warnings };
}

/**
 * Règles revérifiées JUSTE AVANT l'envoi (l'état a pu changer depuis la sélection) : mêmes règles que la sélection
 * pour tout ce qui dépend de l'origine de l'adresse, du type, du domaine, des exclusions, de l'article 14 et des
 * pauses. Les faits propres à la sélection (ambiguïté, lacune, brouillon d'administrateur, date de la vente,
 * résolution DNS) sont contrôlés ailleurs à l'envoi (aperçu, vente à jour, délivrabilité) : ils sont donnés ici
 * comme satisfaits, jamais omis. Même fonction pour la sélection et l'envoi : une seule définition des pauses.
 */
export function evaluateAutopilotSendTime(
  facts: Omit<
    AutopilotCandidateFacts,
    "selectedUnambiguously" | "hasUnpublishedGap" | "humanDraftExists" | "mailDomain" | "saleDate"
  >,
  settings: Pick<
    AutopilotSettings,
    "allowLicitorDecoded" | "allowSearchedAddresses" | "recipientTypes"
  > &
    Art14Settings,
  now: Date,
): AutopilotCandidateVerdict {
  return evaluateAutopilotCandidate(
    {
      ...facts,
      selectedUnambiguously: true,
      hasUnpublishedGap: true,
      humanDraftExists: false,
      mailDomain: "ok",
      saleDate: new Date(now.getTime() + 365 * DAY_MS).toISOString(),
    },
    settings,
    now,
  );
}
