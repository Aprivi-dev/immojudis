import { CATALOGUE_QUALITY_LABELS } from "@/lib/catalogue-quality-labels";
import { AUTOPILOT_RECIPIENT_TYPE_LABELS } from "@/lib/information-agent/autopilot-view";
import { sourceDisplayName } from "@/lib/source-names";

/**
 * Libellés des alertes d'exploitation (`public.operational_alerts`) : seule table de l'administration.
 * Le diagnostic opérationnel (`admin-readiness.ts`) les applique côté serveur : l'accueil, Opérations >
 * Alertes et le diagnostic des services reçoivent des chaînes, sans charger ces tables (budget de
 * JavaScript). Aucune clé technique n'arrive à l'écran : une clé absente reçoit un libellé de repli lisible.
 *
 * Les clés viennent des migrations de `supabase/` : `app_private.sync_operational_alert` (santé
 * d'exploitation, observateur du pipeline, Agent IA, catalogue) et les fonctions `sync_*_alert(s)` ; seule la
 * famille `emails.deferred.` est écrite par l'application (`deferred-email-alert.ts`). Une
 * nouvelle clé s'ajoute ici avec la migration qui la crée. Le libellé dit ce qui ne va pas ; les seuils
 * restent dans la base (aucun n'est recopié ici). Module pur, sans import serveur.
 */

type AlertPlace = { href: string; label: string };

/** Endroit où agir sur l'alerte. */
const PLACES = {
  operations: { href: "/admin/operations", label: "Opérations" },
  agentReplies: { href: "/admin/agent-ia?onglet=reponses", label: "Agent IA › Réponses" },
  agentSends: { href: "/admin/agent-ia?onglet=envois", label: "Agent IA › Envois" },
  agentPilot: { href: "/admin/agent-ia?onglet=pilote", label: "Agent IA › Pilote" },
  quality: { href: "/admin/quality", label: "Qualité des données" },
  pepites: { href: "/admin/quality?onglet=pepites", label: "Qualité des données › Pépites" },
  clients: { href: "/admin/comptes?onglet=clients", label: "Comptes › Clients" },
  settings: { href: "/admin/settings", label: "Configuration" },
  compliance: { href: "/admin/compliance", label: "Conformité" },
} satisfies Record<string, AlertPlace>;

type PlaceId = keyof typeof PLACES;
type AlertEntry = readonly [label: string, place: PlaceId];

const ALERT_LABELS: Record<string, AlertEntry> = {
  // Procédures : `docs/runbooks/pipeline-enrichment-stalled.md` (stalled, exhausted),
  // `docs/runbooks/pipeline-import-unhealthy.md`, `docs/runbooks/pipeline-source-*.md` (familles
  // `pipeline.source.`) et `docs/runbooks/catalogue-quality-licitor-lot-mismatch.md`.
  "pipeline.enrichment.stalled": ["Enrichissement des fiches à l’arrêt", "operations"],
  "pipeline.enrichment.exhausted": [
    "Fiches abandonnées après toutes les tentatives d’enrichissement",
    "operations",
  ],
  "pipeline.import.unhealthy": ["Collectes en échec ou bloquées", "operations"],
  "pipeline.inventory.stale": ["Aucun inventaire complet récent des sources", "operations"],
  "pipeline.scheduler.disabled": ["Planification automatique des collectes coupée", "settings"],
  "pipeline.documents_backlog.low_yield": ["Lecture des pièces jointes trop lente", "operations"],
  "refresh_queue.stale": ["Demandes d’actualisation des fiches en attente", "operations"],
  "catalogue.invalidation.backlog": ["Mises à jour du catalogue en attente", "operations"],
  // Migration 20270103160000. Procédure : `docs/runbooks/ventes-masquees-en-hausse.md`.
  "catalogue.withheld_sales.rise": ["Ventes masquées ou annonces refusées en hausse", "operations"],
  "catalogue.duplicates.cross_source": ["Doublons entre sources dans le catalogue", "quality"],
  "valuation.queue.degraded": ["File des estimations en difficulté", "quality"],
  "pepites.evaluation.stale": ["Évaluation des pépites en retard", "pepites"],
  "information_agent.unrouted.pending": [
    "Messages reçus sans dossier, en attente de traitement",
    "agentReplies",
  ],
  "information_agent.inbound.stuck": ["Réponses reçues bloquées avant traitement", "agentReplies"],
  "information_agent.mission.stuck": ["Prises de contact bloquées à l’envoi", "agentSends"],
  "information_agent.send.unverified": ["Envois de l’Agent IA au résultat inconnu", "agentSends"],
  "information_agent.delivery.bounce_rate": [
    "Trop d’adresses rejetées sur les envois de l’Agent IA",
    "agentSends",
  ],
  "information_agent.delivery.complaint": [
    "Plainte d’un destinataire de l’Agent IA (message signalé comme indésirable)",
    "agentSends",
  ],
  "information_agent.cron.blocked": ["Tâches planifiées de l’Agent IA bloquées", "agentPilot"],
  "information_agent.autopilot.auto_stop": [
    "Pilote de l’Agent IA arrêté automatiquement",
    "agentPilot",
  ],
  "information_agent.autopilot.searched_addresses_closed": [
    "Pilote de l’Agent IA : adresses retrouvées par recherche fermées après une erreur de destinataire ou un rebond",
    "agentPilot",
  ],
  // Procédure : `docs/runbooks/information-agent.md`, « Pause technique ».
  "information_agent.autopilot.warning.technical_pause": [
    "Pilote de l’Agent IA en pause après une panne technique, reprise automatique prévue",
    "agentPilot",
  ],
  // Procédure : `docs/runbooks/information-agent.md`, section « Si aucun passage n’a lieu » (rappelée dans le
  // détail de l'alerte, donc dans son e-mail).
  "information_agent.autopilot.silent": [
    "Pilote de l’Agent IA muet : aucun passage planifié dans la plage d’envoi",
    "agentPilot",
  ],
  // Migration 20270101100000. Procédures : `docs/runbooks/information-agent.md`, sections « Mode réel bloqué »,
  // « Sonde automatique d’aller-retour » et « Réponses en attente de relecture ».
  "information_agent.autopilot.blocked": [
    "Pilote de l’Agent IA en mode réel, mais aucun envoi possible depuis plus de 24 heures",
    "agentPilot",
  ],
  "information_agent.roundtrip.missing": [
    "Réception des réponses de l’Agent IA : le contrôle automatique a échoué (raison dans le détail)",
    "agentPilot",
  ],
  "information_agent.review.waiting": [
    "Réponses de l’Agent IA en attente de relecture (plus de 48 heures, vente proche ou lecture abandonnée)",
    "agentReplies",
  ],
  // Migration 20270105003410. Procédure : `docs/runbooks/information-agent.md`, « Retrait d’une visite ».
  "information_agent.visit.withdrawn": [
    "Visites publiées par l’Agent IA puis retirées de la fiche, à vérifier",
    "agentReplies",
  ],
  // Même famille de clés que les avertissements à mi-seuil, mais sans seuil d'arrêt : un passage du pilote a
  // rencontré une erreur (brouillon, annulation, aperçu, marque de simulation). Libellé propre, avant la famille.
  "information_agent.autopilot.warning.run_errors": [
    "Pilote de l’Agent IA : dernier passage en erreur",
    "agentPilot",
  ],
  // Même famille, sans seuil d'arrêt : preuve d'aller-retour de plus de 25 jours, ou expirée à 30 jours
  // (le mode réel est alors bloqué). Code `roundtrip_expiry` de `information-agent-autopilot.ts`.
  "information_agent.autopilot.warning.roundtrip_expiry": [
    "Pilote de l’Agent IA : dernière preuve de réception trop ancienne (échéance de 30 jours)",
    "agentPilot",
  ],
  // Même famille, sans seuil d'arrêt : mode réel sans envoi depuis deux jours ouvrés (`autopilot-no-send.ts`).
  "information_agent.autopilot.warning.no_send": [
    "Pilote de l’Agent IA en mode réel : aucun envoi depuis deux jours ouvrés (motif dans le détail)",
    "agentPilot",
  ],
  // Migration 20261213100200 : appels au modèle de « Ce que l'annonce ne dit pas » et « Interroger le
  // dossier » en échec ; les catégories de panne sont dans le détail de l'alerte. Procédure :
  // `docs/runbooks/dossier-ai-calls-failing.md`.
  "dossier_ai.calls.failing": ["Lectures par IA des fiches en panne", "operations"],
  "billing.reconciliation.mismatch": ["Écart entre Stripe et les abonnements", "clients"],
  "stripe.webhook.unhealthy": ["Notifications de paiement Stripe en échec", "clients"],
  // Migration 20261230100000. Procédure : `docs/runbooks/stripe-webhook-unhealthy.md`.
  "stripe.webhook.rejected": ["Notifications de paiement Stripe refusées par le site", "clients"],
  "stripe.webhook.unrecovered": ["Notifications de paiement Stripe restées en échec", "clients"],
  "cron.stale": ["Tâches planifiées en retard", "settings"],
  "alerts.delivery.late": ["Alertes e-mail des comptes envoyées en retard", "settings"],
  "retention.sale.overdue": ["Ventes à purger au-delà de leur durée de conservation", "settings"],
  "dvf.freshness": ["Données de ventes de référence (DVF) à actualiser", "settings"],
  "auction_scenarios.snapshot.stale": ["Scénarios d’enchères non recalculés", "settings"],
  "flood_risk.observation.degraded": ["Lecture du risque d’inondation dégradée", "settings"],
  "flood_risk.write_blocked": ["Enregistrement du risque d’inondation bloqué", "settings"],
  "compliance.privacy_requests.due_soon": [
    "Demande de droits proche de son échéance",
    "compliance",
  ],
  "compliance.privacy_requests.overdue": [
    "Demande de droits en retard : échéance dépassée",
    "compliance",
  ],
  "compliance.privacy_requests.awaiting_operator": [
    "Demande de droits à prendre en charge",
    "compliance",
  ],
};

/** `pipeline.source.<source>.<contrôle>` : une alerte par source supervisée. */
const SOURCE_CHECK_LABELS: Record<string, string> = {
  missed: "inventaire complet en retard",
  drop: "nombre d’annonces en forte baisse",
  publication: "échecs de publication",
  publication_stale: "publication complète en retard",
  stale_listings: "fiches non revérifiées à temps",
  // Migration 20261204100000 : site muet depuis 72 h, collectes et fiches arrêtées 7 jours, rien n'est retiré.
  suspended_unreachable: "site injoignable, collectes suspendues 7 jours",
};

/** `emails.deferred.<envoi>` : envois de `DEFERRED_EMAIL_JOBS` (`deferred-email-alert.ts`). */
const DEFERRED_EMAIL_LABELS: Record<string, string> = {
  "alert-notifications": "alertes des comptes",
  "sale-reminders": "rappels d’audience",
  "sale-results": "résultats des ventes suivies",
  "sale-completions": "ventes débloquées complétées",
  "weekly-digest": "bilan de la semaine",
  "trial-end-email": "fin d’essai",
  "onboarding-email": "accueil des nouveaux comptes",
  "privacy-requests": "suivi des demandes de droits",
  "commercial-confirmations": "confirmations de commande",
};

/** `fact_registry.<contrôle>` : les treize contrôles quotidiens du registre (migration 20261118100300). */
const FACT_REGISTRY_CHECK_LABELS: Record<string, string> = {
  projection_drift: "fiche qui ne reflète plus les décisions",
  triggers_not_always: "déclencheur du registre manquant ou modifié",
  column_mismatch: "colonne tenue différente de sa pièce",
  registry_label: "source « registre » sans pièce qui la tienne",
  echo_suspected: "écho d’une pièce suspecté dans l’annonce",
  internal_column_copied: "champ interne recopié dans les données brutes",
  events_burst: "rafale d’écritures directes",
  echo_suppressed: "écho écarté récemment",
  echo_blocked: "écriture bloquée par un écho",
  stale_listing: "annonce muette sur un champ tenu",
  reprojection_enabled: "relance planifiée de la projection ouverte",
  final_decisions: "décision définitive enregistrée",
  final_decisions_over_limit: "plafond des décisions définitives dépassé",
};

/**
 * `information_agent.autopilot.warning.<code>` : avertissements du pilote, à mi-chemin d'un seuil d'arrêt
 * (codes des règles du pilote, que ce module ne peut pas importer : les fichiers du pilote ne bougent pas).
 */
const AUTOPILOT_WARNING_LABELS: Record<string, string> = {
  bounce_early: "rebonds définitifs dès les premiers envois",
  bounce_rate: "taux de rebonds définitifs",
  policy_rejections: "rejets de politique ou de contenu",
  delivery_rate: "taux de messages remis",
  oppositions: "oppositions des destinataires",
  api_errors: "erreurs du fournisseur d’envoi",
  delayed_24h: "messages retardés sur 24 h",
};

/** Libellé d'une famille, précisé par le contrôle quand il est connu. */
function familyLabel(base: string, table: Readonly<Record<string, string>>, check: string): string {
  const detail = own(table, check);
  return detail ? `${base} : ${detail}` : base;
}

/** Familles dont la clé porte un nom variable (source, contrôle, code d'avertissement). */
const FAMILIES: Array<{ prefix: string; describe: (rest: string) => AlertEntry }> = [
  {
    prefix: "pipeline.source.",
    describe: (rest) => {
      const cut = rest.lastIndexOf(".");
      const source = cut > 0 ? rest.slice(0, cut) : rest;
      const check = cut > 0 ? own(SOURCE_CHECK_LABELS, rest.slice(cut + 1)) : undefined;
      return [`Source ${sourceName(source)} : ${check ?? "anomalie de collecte"}`, "operations"];
    },
  },
  {
    prefix: "catalogue.source_absence.",
    describe: (source) => [
      `Source ${sourceName(source)} : trop de ventes absentes d’un coup, retrait bloqué`,
      "operations",
    ],
  },
  {
    prefix: "catalogue.unseen_undated.",
    describe: (source) => [
      `Source ${sourceName(source)} : trop de ventes sans date non revues d’un coup, passage en statut inconnu bloqué`,
      "operations",
    ],
  },
  {
    prefix: "catalogue.quality.",
    describe: (check) => [
      familyLabel("Qualité du catalogue", CATALOGUE_QUALITY_LABELS, check),
      "quality",
    ],
  },
  // Procédure : `docs/runbooks/alerts-delivery-late.md`.
  {
    prefix: "emails.deferred.",
    describe: (job) => [
      familyLabel("Emails reportés, limite d’envoi ou temps manquant", DEFERRED_EMAIL_LABELS, job),
      "settings",
    ],
  },
  {
    prefix: "fact_registry.",
    describe: (check) => [
      familyLabel("Registre des pièces", FACT_REGISTRY_CHECK_LABELS, check),
      "agentReplies",
    ],
  },
  {
    prefix: "information_agent.autopilot.warning.",
    describe: (code) => [
      familyLabel("Pilote de l’Agent IA proche d’un seuil d’arrêt", AUTOPILOT_WARNING_LABELS, code),
      "agentPilot",
    ],
  },
  // Une alerte par type (migration 20270105002500).
  {
    prefix: "information_agent.autopilot.recipient_type_suspended.",
    describe: (type) => [
      familyLabel(
        "Pilote de l’Agent IA : destinataires retirés après une réponse « mauvais destinataire »",
        AUTOPILOT_RECIPIENT_TYPE_LABELS,
        type,
      ),
      "agentPilot",
    ],
  },
];

/**
 * Repli d'une clé absente des tables ci-dessus, d'après son premier segment. Les alertes `reference.*`
 * (référentiels externes) passent toujours par ici : le contrôle de sécurité interdit de nommer leurs
 * tables privées hors de leur module de lecture.
 */
const FALLBACKS: Record<string, AlertEntry> = {
  pipeline: ["Alerte de collecte non répertoriée", "operations"],
  catalogue: ["Alerte du catalogue non répertoriée", "quality"],
  information_agent: ["Alerte de l’Agent IA non répertoriée", "agentPilot"],
  reference: ["Référentiel externe (loyers, zonage) à actualiser", "settings"],
  compliance: ["Alerte de conformité non répertoriée", "compliance"],
};
const DEFAULT_FALLBACK: AlertEntry = ["Alerte d’exploitation non répertoriée", "settings"];

/** Nom lisible de la source ; une source absente de la table garde son nom de supervision. */
function sourceName(source: string): string {
  return sourceDisplayName(source) ?? source;
}

/** Lecture d'une table sans remonter au prototype (`constructor`, `toString`…). */
function own<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

export type OperationalAlertDescription = { label: string; place: AlertPlace };

/** Libellé français d'une alerte et lien vers l'endroit où agir. Jamais la clé brute. */
export function describeOperationalAlert(key: string): OperationalAlertDescription {
  const family = FAMILIES.find((item) => key.startsWith(item.prefix));
  const [label, place] =
    own(ALERT_LABELS, key) ??
    family?.describe(key.slice(family.prefix.length)) ??
    own(FALLBACKS, key.split(".")[0]) ??
    DEFAULT_FALLBACK;
  return { label, place: PLACES[place] };
}

/** État d'une alerte : ouverte, ou refermée mais encore listée tant que sa notification n'est pas partie. */
export function operationalAlertStateLabel(status: string): string {
  return status === "open" ? "Ouverte" : "Refermée";
}

const SEVERITY_LABELS: Record<string, string> = {
  critical: "Critique",
  warning: "Avertissement",
};

export function operationalAlertSeverityLabel(severity: string): string {
  return own(SEVERITY_LABELS, severity) ?? "Gravité inconnue";
}

/** État de la notification envoyée à l'équipe (`notification_status`). */
const NOTIFICATION_LABELS: Record<string, string> = {
  pending: "En attente",
  processing: "En cours d’envoi",
  delivered: "Envoyée",
  failed: "En échec",
};

export function operationalAlertNotificationLabel(status: string): string {
  return own(NOTIFICATION_LABELS, status) ?? "État inconnu";
}

/** Tout ce que l'écran affiche d'une alerte, mis en forme côté serveur. */
export function operationalAlertLabels(alert: {
  key: string;
  severity: string;
  status: string;
  deliveryStatus: string;
}) {
  return {
    ...describeOperationalAlert(alert.key),
    severityLabel: operationalAlertSeverityLabel(alert.severity),
    stateLabel: operationalAlertStateLabel(alert.status),
    notificationLabel: operationalAlertNotificationLabel(alert.deliveryStatus),
  };
}
