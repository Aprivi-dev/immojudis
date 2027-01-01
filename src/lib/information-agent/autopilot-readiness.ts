import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { LEGAL_DOCUMENTS, privacyVersionAtLeast } from "@/lib/legal-documents";
import {
  AUTOPILOT_ART14_LIVE_MAX_DAYS,
  type AutopilotSettings,
  type AutopilotStats,
} from "@/lib/information-agent/autopilot-rules";
import { informationAgentPortalSecret } from "@/lib/information-agent-signed-link";
import { assertInformationAgentControllerIdentity } from "@/lib/information-agent/message-guards";
import {
  informationAgentCanaryOnly,
  informationAgentOutboundEnabled,
} from "@/lib/information-agent/config";
import { informationAgentCaseReference } from "@/lib/information-agent/case-reference";
import { getPublishedInformationAgentEmailTemplate } from "@/lib/admin-information-agent-email-template";
import {
  INFORMATION_AGENT_QUESTION_AUDIENCES,
  type InformationAgentQuestionAudience,
} from "@/lib/information-agent/recipient-questions";
import {
  informationAgentAudienceTemplateFingerprint,
  informationAgentTemplateFingerprint,
} from "@/lib/information-agent/template-fingerprint";

/**
 * Version minimale de la politique de confidentialité sans laquelle le mode réel est REFUSÉ : celle qui décrit
 * l'envoi automatique aux avocats, adresses Licitor décodées comprises (accord écrit de Licitor, décision du
 * propriétaire du 23/11/2026 ; la 2026-11-23.1 les excluait). Comparée à la version en vigueur
 * (`LEGAL_DOCUMENTS.privacy.version`) : tant que cette version n'est pas publiée, le mode réel reste impossible.
 */
export const AUTOPILOT_LEGAL_MIN_PRIVACY_VERSION = "2026-11-23.2";

/**
 * Version minimale de la politique de confidentialité pour écrire automatiquement à un autre destinataire qu'un
 * avocat : la première qui décrit ces envois et l'exclusion d'une adresse de service. Nulle tant qu'aucune version
 * publiée ne les décrit : aucun de ces types ne peut alors être ouvert.
 */
const AUTOPILOT_RECIPIENT_TYPES_MIN_PRIVACY_VERSION: string | null = null;

/**
 * Décision du propriétaire du 23/11/2026 : 15 envois manuels, compensés par le plafond de 5 envois par jour en
 * phase 1 et l'arrêt automatique sur rebonds et plaintes.
 *
 * RÈGLES LIÉES : ce seuil, le taux de 3 % de rebonds définitifs, les 7 jours de simulation, la date minimale de
 * l'AIPD et les 30 jours de l'aller-retour sont aussi vérifiés par la porte SQL de
 * `set_information_agent_autopilot_mode` (migration 20261209100300). Les deux changent ensemble.
 */
const AUTOPILOT_MIN_MANUAL_SENDS = 15;
const AUTOPILOT_MIN_SIMULATION_DAYS = 7;
/**
 * AIPD attestée le 23/11/2026 ou après (minuit, heure de Paris) : la version qui couvre l'envoi automatique. Une
 * attestation antérieure portait sur le traitement sans pilote.
 */
const AUTOPILOT_MIN_AIPD_ATTESTED_AT = "2026-11-22T23:00:00.000Z";
/**
 * Jours de simulation effectifs exigés en plus des 7 jours écoulés : jours avec au moins un envoi simulé par un
 * passage PLANIFIÉ et sans passage en erreur, planifié ou lancé à la main (`cleanSimulationDays`). 5 : les jours
 * ouvrés d'une semaine, seuls jours de passage (lundi au vendredi). Un pilote muet, plafonné ou en erreur ne remplit
 * plus la porte en laissant passer le temps, ni des passages lancés à la main quand la tâche planifiée ne tourne pas.
 */
const AUTOPILOT_MIN_CLEAN_SIMULATION_DAYS = 5;
const AUTOPILOT_ROUNDTRIP_MAX_AGE_DAYS = 30;
/**
 * Au-delà de cet âge, la preuve d'aller-retour approche de son échéance : le pilote ouvre un avertissement
 * d'exploitation (`autopilotRoundtripExpiry`), cinq jours avant que le contrôle `roundtrip` ne bloque le mode réel.
 */
const AUTOPILOT_ROUNDTRIP_WARNING_AGE_DAYS = 25;
/** Au-delà de cet âge de la preuve, le pilote envoie une sonde : trois semaines d'essais avant l'échéance. */
const AUTOPILOT_ROUNDTRIP_PROBE_AGE_DAYS = 7;
const DAY_MS = 86_400_000;

/** Libellé de chaque contrôle, partagé par l'écran et l'alerte de blocage du mode réel (`autopilot-blockage.ts`). */
const AUTOPILOT_READINESS_LABELS = {
  outbound_env: "Envoi activé dans l’environnement, canari coupé",
  secrets: "Secrets et identité du responsable de traitement",
  from_domain: "Expéditeur sur le domaine d’envoi et de réception",
  resend_domain: "Domaine Resend vérifié (envoi et réception)",
  roundtrip: "Aller-retour de réception prouvé depuis moins de 30 jours",
  privacy_version: "Politique de confidentialité à la version minimale requise",
  live_allowed: "Mode réel autorisé par la migration du lot 3",
  art14_live: `Règle de l’article 14 active, délai de ${AUTOPILOT_ART14_LIVE_MAX_DAYS} jours au plus`,
  aipd: "AIPD attestée le 23/11/2026 ou après",
  manual_sends: `Au moins ${AUTOPILOT_MIN_MANUAL_SENDS} envois manuels réels, taux propres`,
  simulation: "Au moins 7 jours de simulation, dont 5 jours effectifs, sans anomalie",
  template_approved: "Modèle de message approuvé pour l’envoi automatique",
  no_blocked_mission: "Aucune mission bloquée ni envoi à vérifier",
  acting_admin: "Administrateur d’exécution toujours administrateur",
} as const;

/** Libellé d'une clé du journal ; une clé d'une ancienne version est rendue telle quelle. */
export function autopilotReadinessLabel(key: string): string {
  return (AUTOPILOT_READINESS_LABELS as Record<string, string | undefined>)[key] ?? key;
}

type AutopilotReadinessCheck = { key: string; label: string; ok: boolean; detail: string };

/**
 * Modèles de message figés pour l'envoi automatique : le pilote n'envoie qu'avec un modèle dont l'empreinte
 * (`informationAgentTemplateFingerprint`) est inscrite dans `INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE` (une ou
 * plusieurs empreintes, séparées par des virgules). Un texte modifié change l'empreinte : le mode réel s'arrête de
 * lui-même pour le modèle publié (`template_approved`), et le type concerné se ferme pour un modèle propre à un
 * destinataire (`autopilotRecipientTypeGaps`), jusqu'à ce que le propriétaire inscrive la nouvelle empreinte.
 */
export function autopilotTemplateApproved(
  fingerprint: string,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const approved = (env.INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE ?? "").split(",");
  return approved.some((value) => value.trim().toLowerCase() === fingerprint);
}

/** Ce qui empêche d'ouvrir un type de destinataire ; mêmes codes dans le journal des candidats écartés. */
export type AutopilotRecipientTypeGap =
  | "recipient_template_missing"
  | "recipient_template_not_approved"
  | "recipient_privacy_version"
  | "notary_send_closed";

/**
 * Conditions manquantes pour que le pilote écrive à ce type de destinataire : un texte propre et approuvé, une
 * politique de confidentialité qui le décrit et, pour les notaires, l'ouverture de leurs envois. Vide pour l'avocat :
 * ses conditions sont celles du mode réel (`evaluateAutopilotReadiness`). Contrôlé à l'ouverture du type, au tri de la
 * file et à la préparation du brouillon.
 */
export function autopilotRecipientTypeGaps(
  type: InformationAgentQuestionAudience,
  env: Readonly<Record<string, string | undefined>>,
  {
    privacyVersion = currentPrivacyVersion(),
    minPrivacyVersion = AUTOPILOT_RECIPIENT_TYPES_MIN_PRIVACY_VERSION,
  }: { privacyVersion?: string; minPrivacyVersion?: string | null } = {},
): AutopilotRecipientTypeGap[] {
  if (type === "lawyer") return [];
  const gaps: AutopilotRecipientTypeGap[] = [];
  const fingerprint = informationAgentAudienceTemplateFingerprint(type);
  if (!fingerprint) gaps.push("recipient_template_missing");
  else if (!autopilotTemplateApproved(fingerprint, env)) {
    gaps.push("recipient_template_not_approved");
  }
  if (!minPrivacyVersion || !privacyVersionAtLeast(privacyVersion, minPrivacyVersion)) {
    gaps.push("recipient_privacy_version");
  }
  if (type === "notary" && env.INFORMATION_AGENT_NOTARY_SEND_ENABLED !== "true") {
    gaps.push("notary_send_closed");
  }
  return gaps;
}

export type AutopilotPublishedTemplate = { revision: number; fingerprint: string };

export type AutopilotRecipientTypeReadiness = {
  type: InformationAgentQuestionAudience;
  /** Empreinte du modèle que ce destinataire reçoit ; nulle : aucun texte propre n'est écrit. */
  fingerprint: string | null;
  gaps: AutopilotRecipientTypeGap[];
};

/** Modèle et conditions manquantes de chaque type de destinataire, pour l'écran d'administration. */
export function autopilotRecipientTypesReadiness(
  publishedTemplate: AutopilotPublishedTemplate,
  env: Readonly<Record<string, string | undefined>>,
): AutopilotRecipientTypeReadiness[] {
  return INFORMATION_AGENT_QUESTION_AUDIENCES.map((type) => ({
    type,
    fingerprint:
      type === "lawyer"
        ? publishedTemplate.fingerprint
        : informationAgentAudienceTemplateFingerprint(type),
    gaps: autopilotRecipientTypeGaps(type, env),
  }));
}

/** Révision et empreinte du modèle que le pilote utiliserait maintenant. Lecture seule. */
export async function loadPublishedTemplateFingerprint(): Promise<AutopilotPublishedTemplate> {
  const template = await getPublishedInformationAgentEmailTemplate();
  return {
    revision: template.revision,
    fingerprint: informationAgentTemplateFingerprint(template.content),
  };
}

const ROUNDTRIP_PROOF_SOURCES = ["attestation", "reply", "probe"] as const;
/**
 * Preuve la plus récente de l'aller-retour de réception, calculée par la base à la volée
 * (`public.information_agent_roundtrip_proof`, migration 20270101100000) : l'attestation manuelle (`attestation`), la
 * sonde automatique du pilote reçue par le webhook (`probe`, voir `roundtrip-probe.ts`) ou une réponse réelle reçue
 * par le webhook, expéditeur authentifié et identique au destinataire, rattachée par son jeton à un dossier envoyé
 * (`reply`, avec ce dossier). Le garde SQL du mode réel lit la même fonction.
 * Jamais d'adresse.
 */
export type AutopilotRoundtripProof = {
  provenAt: string;
  source: (typeof ROUNDTRIP_PROOF_SOURCES)[number];
  caseId: string | null;
};
export type AutopilotReadiness = { ready: boolean; checks: AutopilotReadinessCheck[] };

export type AutopilotReadinessInput = {
  settings: AutopilotSettings;
  stats: AutopilotStats;
  env: Readonly<Record<string, string | undefined>>;
  now: Date;
  roundtripProof: AutopilotRoundtripProof | null;
  /** Nul : état du compte illisible pour le moment (panne passagère) ; le contrôle n'est pas satisfait. */
  actingAdminIsAdmin: boolean | null;
  privacyVersion: string;
  /** Domaines Resend vérifiés (noms) ; `null` : liste illisible, donc non vérifiable. */
  verifiedResendDomains: ReadonlySet<string> | null;
  /** Modèle publié, comparé à l'empreinte approuvée pour l'envoi automatique. */
  publishedTemplate: AutopilotPublishedTemplate;
};

function domainOfFrom(from: string | undefined): string | null {
  const match = from?.match(/@([^>\s]+)>?\s*$/);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Contrôle de préparation : toutes ces conditions doivent être vraies pour passer en mode réel (et à chaque
 * passage en mode réel). Fonction pure, testée sans réseau.
 */
export function evaluateAutopilotReadiness(input: AutopilotReadinessInput): AutopilotReadiness {
  const { settings, stats, env, now } = input;
  const check = (key: keyof typeof AUTOPILOT_READINESS_LABELS, ok: boolean, detail: string) => ({
    key,
    label: AUTOPILOT_READINESS_LABELS[key],
    ok,
    detail,
  });
  const checks: AutopilotReadinessCheck[] = [];

  const outbound = informationAgentOutboundEnabled(env);
  const canaryOff = !informationAgentCanaryOnly(env);
  checks.push(
    check(
      "outbound_env",
      outbound && canaryOff,
      outbound && canaryOff
        ? "INFORMATION_AGENT_OUTBOUND_ENABLED=true et canari coupé."
        : "INFORMATION_AGENT_OUTBOUND_ENABLED doit valoir true et INFORMATION_AGENT_OUTBOUND_CANARY_ONLY false.",
    ),
  );

  let controllerOk = true;
  try {
    assertInformationAgentControllerIdentity(env);
  } catch {
    controllerOk = false;
  }
  const secretsOk =
    Boolean(informationAgentPortalSecret(env)) &&
    Boolean(env.RESEND_API_KEY?.trim()) &&
    Boolean(env.RESEND_WEBHOOK_SECRET?.trim()) &&
    controllerOk;
  checks.push(
    check(
      "secrets",
      secretsOk,
      secretsOk
        ? "Secret du portail (32 octets), clé Resend, secret du webhook et identité présents."
        : "Secret du portail (32 octets), clé Resend, secret du webhook ou identité du responsable manquant.",
    ),
  );

  const inbound = env.INFORMATION_AGENT_INBOUND_DOMAIN?.trim().toLowerCase() ?? "";
  const fromDomain = domainOfFrom(env.INFORMATION_AGENT_EMAIL_FROM?.trim());
  const fromOk = Boolean(
    fromDomain && inbound && (fromDomain === inbound || fromDomain.endsWith(`.${inbound}`)),
  );
  checks.push(
    check(
      "from_domain",
      fromOk,
      fromOk
        ? "L’expéditeur est sur le domaine de réception."
        : "INFORMATION_AGENT_EMAIL_FROM doit être une adresse du domaine INFORMATION_AGENT_INBOUND_DOMAIN.",
    ),
  );

  const resendOk = Boolean(
    input.verifiedResendDomains && fromDomain && input.verifiedResendDomains.has(fromDomain),
  );
  checks.push(
    check(
      "resend_domain",
      resendOk,
      input.verifiedResendDomains === null
        ? "Liste des domaines Resend illisible : non vérifiable."
        : resendOk
          ? "Domaine vérifié chez Resend."
          : "Le domaine de l’expéditeur n’est pas vérifié chez Resend.",
    ),
  );

  const roundtrip = input.roundtripProof ? Date.parse(input.roundtripProof.provenAt) : NaN;
  const roundtripAge = Number.isFinite(roundtrip) ? (now.getTime() - roundtrip) / DAY_MS : Infinity;
  checks.push(
    check(
      "roundtrip",
      roundtripAge < AUTOPILOT_ROUNDTRIP_MAX_AGE_DAYS,
      input.roundtripProof && Number.isFinite(roundtripAge)
        ? `Prouvé il y a ${Math.floor(roundtripAge)} jour(s) par ${describeRoundtripProof(input.roundtripProof)}.`
        : "Jamais prouvé : ni sonde automatique reçue, ni attestation, ni réponse réelle authentifiée rattachée à son dossier.",
    ),
  );

  const privacyOk = privacyVersionAtLeast(
    input.privacyVersion,
    AUTOPILOT_LEGAL_MIN_PRIVACY_VERSION,
  );
  checks.push(
    check(
      "privacy_version",
      privacyOk,
      privacyOk
        ? `Version ${input.privacyVersion}.`
        : `Version publiée ${input.privacyVersion}, version minimale requise ${AUTOPILOT_LEGAL_MIN_PRIVACY_VERSION} (textes du lot 3 non publiés).`,
    ),
  );

  checks.push(
    check(
      "live_allowed",
      settings.liveAllowed,
      settings.liveAllowed
        ? "Verrou levé."
        : "Verrou du lot 3 en place : seule une migration du lot 3 (textes juridiques publiés) le lève.",
    ),
  );

  const art14Ok =
    settings.art14RuleEnabled && settings.art14MaxAgeDays <= AUTOPILOT_ART14_LIVE_MAX_DAYS;
  checks.push(
    check(
      "art14_live",
      art14Ok,
      art14Ok
        ? `Délai de ${settings.art14MaxAgeDays} jour(s).`
        : `Délai réglé à ${settings.art14MaxAgeDays} jour(s) : ramenez-le à ${AUTOPILOT_ART14_LIVE_MAX_DAYS} jours au plus avant le mode réel.`,
    ),
  );

  const aipdAt = settings.aipdAttestedAt ? Date.parse(settings.aipdAttestedAt) : NaN;
  const aipdRecent = aipdAt >= Date.parse(AUTOPILOT_MIN_AIPD_ATTESTED_AT);
  checks.push(
    check(
      "aipd",
      Boolean(settings.aipdAttestedAt && settings.aipdVersion) && aipdRecent,
      !settings.aipdAttestedAt
        ? "Aucune attestation d’AIPD."
        : aipdRecent
          ? `Version ${settings.aipdVersion}.`
          : `Version ${settings.aipdVersion}, attestée avant le 23/11/2026 : attestez la version qui couvre l’envoi automatique.`,
    ),
  );

  const manualRate =
    stats.manualRealSends > 0 ? stats.manualPermanentBounces / stats.manualRealSends : 0;
  const manualOk =
    stats.manualRealSends >= AUTOPILOT_MIN_MANUAL_SENDS &&
    stats.manualComplaints === 0 &&
    manualRate < 0.03;
  checks.push(
    check(
      "manual_sends",
      manualOk,
      `${stats.manualRealSends} envoi(s) manuel(s) réel(s), ${stats.manualComplaints} plainte(s), ${stats.manualPermanentBounces} rebond(s) définitif(s).`,
    ),
  );

  const started = settings.simulationStartedAt ? Date.parse(settings.simulationStartedAt) : NaN;
  const simulationDays = Number.isFinite(started) ? (now.getTime() - started) / DAY_MS : 0;
  const simulationOk =
    simulationDays >= AUTOPILOT_MIN_SIMULATION_DAYS &&
    stats.cleanSimulationDays >= AUTOPILOT_MIN_CLEAN_SIMULATION_DAYS &&
    // Exigé à l'activation seulement. En mode réel, une anomalie passagère bloquerait l'envoi sans fin (le compte
    // part du début de la simulation) : ce sont les arrêts de sécurité (`evaluateAutopilotSafety`) qui agissent.
    (settings.mode === "live" || stats.anomaliesSinceSimulation === 0);
  checks.push(
    check(
      "simulation",
      simulationOk,
      `${Math.floor(simulationDays)} jour(s) de simulation, ${stats.cleanSimulationDays} jour(s) effectif(s) (envoi simulé, aucun passage en erreur), ${stats.anomaliesSinceSimulation} anomalie(s)${settings.mode === "live" ? ", comptées à l’activation seulement" : ""}.`,
    ),
  );

  const templateOk = autopilotTemplateApproved(input.publishedTemplate.fingerprint, env);
  checks.push(
    check(
      "template_approved",
      templateOk,
      templateOk
        ? `Révision ${input.publishedTemplate.revision} approuvée (empreinte ${input.publishedTemplate.fingerprint}).`
        : `Révision ${input.publishedTemplate.revision} publiée, empreinte ${input.publishedTemplate.fingerprint} non approuvée : après relecture, inscrire cette empreinte dans INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE (séparée des autres par une virgule) et redéployer.`,
    ),
  );

  const blocked = stats.stuckSending + stats.unverifiedOpen;
  checks.push(
    check(
      "no_blocked_mission",
      blocked === 0,
      blocked === 0 ? "Aucune." : `${blocked} mission(s) bloquée(s) ou à vérifier.`,
    ),
  );

  checks.push(
    check(
      "acting_admin",
      Boolean(settings.actingAdminId) && input.actingAdminIsAdmin === true,
      input.actingAdminIsAdmin === null
        ? "Lecture impossible pour le moment (panne passagère) : réessayer."
        : input.actingAdminIsAdmin
          ? "Oui."
          : "Le compte d’exécution n’est plus administrateur (ou n’est pas choisi).",
    ),
  );

  return { ready: checks.every((entry) => entry.ok), checks };
}

/** Preuve retenue, pour l'écran et le journal : sa nature et, pour une réponse, la référence du dossier. */
function describeRoundtripProof(proof: AutopilotRoundtripProof): string {
  if (proof.source === "probe") return "la sonde automatique, reçue par le site";
  return proof.source === "reply" && proof.caseId
    ? `une réponse réelle authentifiée, rattachée au dossier ${informationAgentCaseReference(proof.caseId)} (${proof.caseId})`
    : "l’attestation manuelle";
}

/**
 * Échéance de la preuve d'aller-retour la plus récente, de quelque nature qu'elle soit : `expiring` au-delà de
 * 25 jours, `expired` à 30 jours (le contrôle `roundtrip` bloque alors le mode réel), `valid` avant, `unverified`
 * sans preuve lisible. Fonction pure.
 */
export type AutopilotRoundtripExpiry = {
  state: "unverified" | "valid" | "expiring" | "expired";
  ageDays: number | null;
  expiresAt: string | null;
};

export function autopilotRoundtripExpiry(
  proof: AutopilotRoundtripProof | null,
  now: Date,
): AutopilotRoundtripExpiry {
  const verified = proof ? Date.parse(proof.provenAt) : NaN;
  if (!Number.isFinite(verified)) return { state: "unverified", ageDays: null, expiresAt: null };
  const age = (now.getTime() - verified) / DAY_MS;
  return {
    state:
      age >= AUTOPILOT_ROUNDTRIP_MAX_AGE_DAYS
        ? "expired"
        : age > AUTOPILOT_ROUNDTRIP_WARNING_AGE_DAYS
          ? "expiring"
          : "valid",
    ageDays: Math.floor(age),
    expiresAt: new Date(verified + AUTOPILOT_ROUNDTRIP_MAX_AGE_DAYS * DAY_MS).toISOString(),
  };
}

/** Une sonde d'aller-retour est-elle utile ? Aucune preuve, ou une preuve de plus de 7 jours. Fonction pure. */
export function autopilotRoundtripProbeDue(
  proof: AutopilotRoundtripProof | null,
  now: Date,
): boolean {
  const proven = proof ? Date.parse(proof.provenAt) : NaN;
  return !(now.getTime() - proven <= AUTOPILOT_ROUNDTRIP_PROBE_AGE_DAYS * DAY_MS);
}

/** Domaines vérifiés chez Resend (`GET /domains`), `null` si la liste est illisible. Aucune écriture. */
export async function loadVerifiedResendDomains(
  apiKey: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<ReadonlySet<string> | null> {
  if (!apiKey) return null;
  try {
    const response = await fetchImpl("https://api.resend.com/domains", {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      data?: Array<{
        name?: string;
        status?: string;
        capabilities?: { sending?: string; receiving?: string };
      }>;
    };
    return new Set(
      (body.data ?? [])
        .filter(
          (domain) =>
            domain.status === "verified" &&
            domain.capabilities?.sending === "enabled" &&
            domain.capabilities?.receiving === "enabled",
        )
        .flatMap((domain) => (domain.name ? [domain.name.toLowerCase()] : [])),
    );
  } catch {
    return null;
  }
}

/** Preuve d'aller-retour la plus récente (`AutopilotRoundtripProof`), ou null. Lecture seule ; une erreur remonte. */
export async function loadRoundtripProof(
  now = new Date(),
): Promise<AutopilotRoundtripProof | null> {
  const { data, error } = await supabaseAdmin.rpc("information_agent_roundtrip_proof", {
    p_now: now.toISOString(),
  });
  if (error) throw error;
  const row = data?.[0];
  const source = ROUNDTRIP_PROOF_SOURCES.find((known) => known === row?.source);
  if (!row?.proven_at || !source) return null;
  return { provenAt: row.proven_at, source, caseId: row.case_id ?? null };
}

/** Réponse de l'API Auth pour un compte qui n'existe pas (et non une panne). */
function isAuthUserNotFound(error: unknown): boolean {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  return status === 404 || code === "user_not_found";
}

/**
 * Le compte est-il toujours un administrateur actif ? Rôle `admin` au profil ET compte ni supprimé ni suspendu
 * (`banned_until`). Un compte réellement introuvable vaut « non » (le pilote s'arrête). Une lecture impossible
 * (base, panne passagère de l'API Auth) n'est pas une réponse : l'erreur remonte, le passage échoue sans rien
 * faire ni s'arrêter, et le suivant relit l'état (T7, 14/11/2026).
 */
export async function isActiveAdmin(userId: string | null): Promise<boolean> {
  if (!userId) return false;
  const { data, error } = await supabaseAdmin
    .from("user_profiles")
    .select("user_role")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (data?.user_role !== "admin") return false;
  const account = await supabaseAdmin.auth.admin.getUserById(userId);
  if (account.error) {
    if (isAuthUserNotFound(account.error)) return false;
    throw account.error;
  }
  const user = account.data?.user;
  if (!user) return false;
  const bannedUntil = (user as { banned_until?: string | null }).banned_until;
  const deletedAt = (user as { deleted_at?: string | null }).deleted_at;
  return !deletedAt && !(bannedUntil && Date.parse(bannedUntil) > Date.now());
}

export function currentPrivacyVersion(): string {
  return LEGAL_DOCUMENTS.privacy.version;
}
