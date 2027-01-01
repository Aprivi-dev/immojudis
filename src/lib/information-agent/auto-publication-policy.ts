import { z } from "zod";
import { detectPossiblePromptInjection } from "@/lib/information-agent-inbound/prompt-injection";
import {
  detectOptOutAnywhere,
  detectPossibleInformationAgentContactOptOut,
  detectWrongRecipientSignal,
} from "@/lib/information-agent-inbound/reply-intent";
import { detectSaleStatusChange } from "@/lib/information-agent-inbound/sale-status-change";
import { REGISTRY_OCCUPANCY_VALUES } from "@/lib/information-agent-registry-acceptance";
import {
  mentionsDoNotPublish,
  namesPrivatePerson,
} from "@/lib/information-agent/auto-publication-text";
import { visitSlotsOf } from "@/lib/information-agent-inbound/visit-announcement";
import {
  visitReasons,
  type AutoPublicationVisitContext,
} from "@/lib/information-agent/auto-publication-visit";
import { getDisplaySurface, getRecordedSurface } from "@/lib/surface";

/**
 * Moteur de décision « publier ou relire » des informations extraites d'une réponse. MODULE PUR : ni réseau, ni
 * base, ni horloge (l'heure, pour une visite, est donnée par l'appelant).
 *
 * Version 2 (étape 6, décision du propriétaire du 27/11/2026) : conditions STRUCTURELLES (authenticité de la
 * réponse, injection, contradictions, liste fermée), puis le verdict de Claude Haiku (worker Python, table
 * `information_agent_auto_publication_arbitrations`), qui juge la phrase à la place des règles de prudence de la
 * version 1. En mode simulation, la décision est journalisée ; en mode automatique, « publier » appelle la RPC de
 * publication, qui redit en base les contrôles de sécurité (`auto-publication-store.ts`).
 *
 * Conditions structurelles (toutes requises, voir `docs/runbooks/information-agent.md`) : réponse e-mail de
 * l'adresse contactée ou d'une adresse de la même structure, DKIM et DMARC « pass », moins de 30 jours après l'envoi ;
 * dossier adressé à un professionnel au type établi (`information_agent_case_recipients`), répondu ou en relecture,
 * sans opposition (dossier ou contact) ; réponse traitée sans autre motif de relecture que le motif générique
 * `candidate_or_attachment_review` ; information du corps du message lue par les règles (jamais de l'IA seule), ou
 * d'une pièce jointe aux conditions de `attachmentReasons` (décision du propriétaire du 29/11/2026 : vente non exclue
 * de la lecture des pièces, pièce lue en entier par l'IA, fait de l'IA avec citation, ni procès-verbal descriptif ni
 * bail…) ; aucune autre valeur pour ce champ ni dans la réponse (corps et pièces) ni dans une autre information en
 * attente pour la vente ; aucune analyse du message (pièce jointe, lecture du corps) en file, en cours ou à reprendre
 * ; aucun autre message du dossier en relecture bloquante, opposé ou qui demande de ne pas publier ; ni « ne pas
 * publier » ni consigne adressée à un modèle (objet et corps) ; champ de la liste fermée, vide sur la fiche, valeur
 * plausible pour le type de bien ; vente à un seul lot ; plafonds par jour et par dossier. Puis : dernier verdict de
 * Haiku « publier » pour cette valeur, avec la version de prompt courante. Toute donnée manquante ou illisible donne
 * « relecture ».
 *
 * Règles de la version 1 confiées à Haiku (règles de prudence, sans lien avec l'authenticité ni l'injection) :
 * accord des règles et de la lecture par l'IA (`semantic_not_confirmed`), motifs de la phrase (conditionnel,
 * approximation, valeur rapportée, fourchette, correction, renvoi : `statement_review_reason`), nom d'un
 * particulier (`private_person_named`). Leurs codes restent dans la liste pour les décisions déjà écrites.
 */

/** Version de la règle, inscrite au journal avec chaque décision. */
export const AUTO_PUBLICATION_POLICY_VERSION = "auto_publication_v3";

/**
 * Version du prompt de l'arbitre (Claude Haiku). Même valeur que `ARBITER_PROMPT_VERSION` du worker Python
 * (`services/data-pipeline/src/information_agent_auto_publication_arbiter.py`, test de concordance) : un verdict
 * d'une autre version est ignoré (« arbitrage en attente ») et le worker le refait.
 */
export const AUTO_PUBLICATION_ARBITER_VERSION = "auto_publication_arbiter_v3";

/**
 * Codes de motif du verdict de Haiku, liste fermée : même liste que la contrainte de la table des verdicts
 * (migration 20261211100000 ; `private_person_involved` ajouté par 20261212100200) et `ARBITER_REASON_CODES` du
 * worker Python (tests de concordance). Seul `clear_statement` accompagne « publier ».
 */
export const AUTO_PUBLICATION_ARBITER_REASON_LABELS = {
  clear_statement: "déclaration nette de la valeur",
  conditional_or_approximate: "valeur au conditionnel ou approximative",
  other_lot_or_property: "valeur d’un autre lot ou d’un autre bien",
  reported_or_compared_value: "valeur rapportée ou comparée, pas affirmée",
  correction_or_range: "correction, fourchette ou plusieurs valeurs",
  different_quantity: "autre grandeur (terrain, chambres, surface utile…)",
  not_current: "valeur ancienne ou future, pas actuelle",
  do_not_publish_requested: "le professionnel demande de ne pas publier",
  unclear_or_ambiguous: "phrase ambiguë ou peu claire",
  inconsistent_with_record: "valeur incohérente avec la fiche",
  possible_manipulation: "consignes adressées à un modèle",
  private_person_involved:
    "le passage concerne un particulier nommé (débiteur, occupant, locataire) ou en dépend",
  other: "autre raison",
} as const satisfies Record<string, string>;
export type AutoPublicationArbiterReason = keyof typeof AUTO_PUBLICATION_ARBITER_REASON_LABELS;
const ARBITER_REASON_CODES = Object.keys(AUTO_PUBLICATION_ARBITER_REASON_LABELS) as [
  AutoPublicationArbiterReason,
  ...AutoPublicationArbiterReason[],
];

/**
 * Liste fermée des champs éligibles (mise à prix et occupation : décision du propriétaire du 29/11/2026). SEUL
 * endroit qui la définit côté application : la contrainte du journal
 * (`information_agent_auto_publication_decisions_eligible_check`, migration 20270105002900) est comparée à
 * cette liste par un test de concordance. Tout autre champ : toujours relecture.
 */
export const AUTO_PUBLICATION_ELIGIBLE_FIELDS = [
  "surface_m2",
  "land_surface_m2",
  "rooms_count",
  "starting_price_eur",
  "occupancy_status",
  "visit_information",
] as const;
export type AutoPublicationEligibleField = (typeof AUTO_PUBLICATION_ELIGIBLE_FIELDS)[number];

/**
 * Listes fermées de la publication automatique, en un seul endroit côté application : champs éligibles, occupations
 * que le registre tient, types de pièce publiables (cahier des conditions de vente, conditions de vente : tout autre
 * type, nul compris, est refusé), types de bien connus et bornes de la mise à prix (euros, incluses). Mêmes listes
 * que `app_private.information_agent_auto_publication_closed_lists()` (migration 20270105002900) et
 * `AUTO_PUBLICATION_CLOSED_LISTS` du worker Python (test de concordance, qui lit les deux textes).
 */
export const AUTO_PUBLICATION_CLOSED_LISTS = {
  fields: AUTO_PUBLICATION_ELIGIBLE_FIELDS,
  occupancyValues: REGISTRY_OCCUPANCY_VALUES,
  documentKinds: ["cahier_conditions_vente", "conditions_vente"],
  propertyTypes: [
    "house",
    "apartment",
    "building",
    "commercial",
    "mixed",
    "land",
    "parking",
    "other",
  ],
  startingPriceEur: [1, 100_000_000],
} as const;

/** Modes du réglage. « auto » publie (étape 6) ; seul un administrateur le pose, avec son jeton. */
export const AUTO_PUBLICATION_MODES = ["off", "simulation", "auto"] as const;
export type AutoPublicationMode = (typeof AUTO_PUBLICATION_MODES)[number];

/**
 * Plafonds appliqués dès la simulation. Par jour (heure de Paris) : au plus 10 informations publiées (ou
 * qui l'auraient été). Par dossier : au plus 2, sur tous les champs éligibles ; une réponse qui remplirait
 * d'un coup surface, terrain et pièces garde la troisième en relecture. En mode automatique, la RPC de
 * publication tient les mêmes plafonds en base, sous verrou (mêmes valeurs, migration 20261211100000).
 */
export const AUTO_PUBLICATION_DAILY_CAP = 10;
export const AUTO_PUBLICATION_CASE_CAP = 2;

/** Délai maximal entre l'envoi de la demande et la réception de la réponse. */
const AUTO_PUBLICATION_REPLY_WINDOW_DAYS = 30;
const REPLY_WINDOW_MS = AUTO_PUBLICATION_REPLY_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/**
 * Seul motif de relecture de la réception qui ne bloque pas : il est posé sur toute réponse qui a un corps
 * (`information-agent-inbound.ts`). Tous les autres (expéditeur, authentification, opposition possible, mauvais
 * destinataire, consigne adressée à un modèle, réponse ambiguë, lot) bloquent.
 */
const NON_BLOCKING_INBOUND_REVIEW_REASONS: ReadonlySet<string> = new Set([
  "candidate_or_attachment_review",
]);

/**
 * Taille maximale (objet et corps réunis, en caractères) d'un texte analysé par les détecteurs. Au-delà,
 * le texte n'est ni analysé ni tronqué en silence : la décision est « relecture », motif `input_unreadable`.
 * Les détecteurs restent linéaires (test de durée sur 100 000 caractères hostiles) ; ce plafond borne en
 * plus le temps de la passe des réponses.
 */
export const AUTO_PUBLICATION_MAX_ANALYZED_TEXT_CHARS = 200_000;

/**
 * Motifs de refus du moteur : codes du journal et libellés affichés dans l'onglet Réponses. La contrainte
 * `information_agent_auto_publication_decisions_reasons_check` porte la même liste (test de concordance).
 */
export const AUTO_PUBLICATION_REASON_LABELS = {
  input_unreadable: "données manquantes ou illisibles : relecture par précaution",
  field_not_eligible:
    "champ hors de la liste fermée (surface, terrain, nombre de pièces, mise à prix, occupation, visite)",
  candidate_not_pending: "information en conflit avec la fiche ou déjà traitée",
  not_email_reply:
    "information arrivée par le portail, consignée à la main ou reçue sans référence de dossier",
  sender_not_contacted_address:
    "l’expéditeur n’est ni l’adresse contactée ni une adresse de la même structure",
  sender_not_authenticated: "authentification DKIM et DMARC incomplète",
  reply_outside_window: "réponse reçue hors du délai de 30 jours après l’envoi",
  recipient_not_lawyer: "dossier adressé à un autre destinataire que l’avocat poursuivant",
  case_not_replied: "le dossier est clos, en échec ou opposé",
  attachment_source: "information tirée d’une pièce jointe, pas du corps du message",
  semantic_only_body:
    "information lue par l’IA seule dans le corps du message, sans accord des règles",
  semantic_not_confirmed:
    "l’IA n’a pas confirmé la valeur (lecture absente, ancienne ou en désaccord, ou fait d’une pièce lu par les seules règles)",
  other_value_in_reply: "la réponse contient une autre valeur pour ce champ",
  other_value_for_sale: "une autre information en attente propose une autre valeur pour ce champ",
  later_message_in_case:
    "un message postérieur du dossier est en relecture, en cours de traitement ou demande de ne pas publier",
  statement_review_reason: "motif de relecture sur la phrase ou le lot",
  reply_in_review:
    "la réponse a un motif de relecture de la réception (expéditeur, opposition, consignes, lot…) ou n’est pas traitée",
  possible_manipulation: "soupçon de manipulation (consignes adressées à un modèle)",
  do_not_publish_requested: "la réponse demande de ne pas publier",
  private_person_named: "la réponse nomme un particulier",
  field_not_empty: "le champ est déjà renseigné sur la fiche",
  field_already_filled_in_simulation: "une autre information a déjà rempli ce champ",
  implausible_value: "valeur invraisemblable pour ce type de bien, ou type de bien inconnu",
  daily_cap_reached: `plafond atteint : ${AUTO_PUBLICATION_DAILY_CAP} informations par jour`,
  case_cap_reached: `plafond atteint : ${AUTO_PUBLICATION_CASE_CAP} informations par dossier`,
  other_message_in_case:
    "un message antérieur du dossier est en relecture, opposé ou demande de ne pas publier",
  contact_opposed: "le professionnel s’est opposé (cette adresse, une autre ou sa structure)",
  multi_lot_sale: "vente à plusieurs lots : rattachement au lot à vérifier",
  arbiter_pending: "verdict de l’IA (Claude Haiku) pas encore rendu",
  arbiter_unavailable: "verdict de l’IA indisponible (erreur, délai ou réponse invalide)",
  arbiter_declined: "l’IA (Claude Haiku) ne confirme pas la publication",
  arbiter_value_mismatch: "le verdict de l’IA porte sur une autre valeur",
  publication_failed: "la publication a échoué : relecture humaine",
  evidence_pending:
    "une analyse du message (pièce jointe ou lecture du corps) est en cours ou à reprendre",
  attachment_unreadable:
    "une pièce du message (ou la lecture du corps) n’a pas été lue en entier par l’IA : mot de passe, format non pris en charge, échec, lecture partielle ou page de l’information non lue",
  arbiter_skipped:
    "l’IA n’a pas été appelée : réponse trop longue pour être lue en entier, ou consignes adressées à un modèle",
  publication_deferred:
    "publication reportée après une erreur réseau ; nouvel essai à la passe suivante",
  attachment_kind_excluded:
    "pièce jamais publiée automatiquement : ni cahier ni conditions de vente",
  source_page_in_pv_or_lease:
    "valeur lue dans une annexe procès-verbal ou bail du cahier (ou citation qui nomme le preneur, le bailleur, un locataire ou un occupant), ou page source inconnue",
  source_page_in_control_sample:
    "valeur lue sur une page de l’échantillon de contrôle du filtre des pages : jamais publiée automatiquement",
  attachment_reading_excluded:
    "vente exclue de la lecture automatique des pièces : rien n’est publié d’une pièce",
  recipient_not_established:
    "destinataire sans type établi (adresse saisie ou retrouvée par recherche, greffe, rôle inconnu, ou message envoyé avant l’annonce de la publication sans relecture)",
  publication_not_announced:
    "le message envoyé n’annonçait pas la reprise des dates de visite sans relecture",
  visit_out_of_window:
    "date de visite passée, le jour de l’audience ou après, ou date d’audience inconnue",
  visit_conflict: "la fiche donne déjà une autre visite qui peut contredire celle-ci",
} as const satisfies Record<string, string>;

export type AutoPublicationReason = keyof typeof AUTO_PUBLICATION_REASON_LABELS;

export type AutoPublicationDecision =
  | { outcome: "would_publish"; reasons: [] }
  | { outcome: "review"; reasons: AutoPublicationReason[] };

/** Lecture du message : voir `messageEvidenceState`. */
export type MessageEvidenceState = "complete" | "pending" | "unreadable";

/** Une analyse d'une pièce du message (ou de son corps), telle que lue en base. */
export type MessageEvidenceAnalysis = {
  status: string;
  attempts: number;
  lockedAt: string | null;
  /** `metadata.reading.complete` de l'analyse : true seulement si tout a été lu, sans coupure. */
  complete: unknown;
};

/**
 * Essais d'une analyse : `claim_information_agent_evidence_extractions` reprend une analyse tant que `attempts < 3`,
 * et une analyse en cours depuis 45 minutes. Mêmes bornes que `app_private.information_agent_message_evidence_state`
 * (migration 20261211100000).
 */
const EVIDENCE_MAX_ATTEMPTS = 3;
const EVIDENCE_STALE_LOCK_MS = 45 * 60 * 1000;

/**
 * État de la lecture d'un message, à partir de ses analyses (même règle que la base) : « pending » si une analyse est
 * en file ou en échec avec des essais restants, ou en cours et encore reprenable ; sinon « unreadable » si une
 * analyse ne lira jamais tout (mot de passe, format non pris en charge, échec définitif, bloquée avec ses essais
 * épuisés, ou terminée sans lecture complète), ou si une pièce a été refusée à la réception ; sinon « complete ».
 */
export function messageEvidenceState(
  analyses: readonly MessageEvidenceAnalysis[],
  now: Date,
  attachmentRefused = false,
): MessageEvidenceState {
  const pending = analyses.some((analysis) => {
    if (analysis.status === "queued" || analysis.status === "failed") {
      return analysis.attempts < EVIDENCE_MAX_ATTEMPTS;
    }
    if (analysis.status !== "processing") return false;
    const locked = timestamp(analysis.lockedAt);
    return (
      analysis.attempts < EVIDENCE_MAX_ATTEMPTS ||
      (locked !== null && locked >= now.getTime() - EVIDENCE_STALE_LOCK_MS)
    );
  });
  if (pending) return "pending";
  const unreadable = analyses.some(
    (analysis) => analysis.status !== "completed" || analysis.complete !== true,
  );
  return unreadable || attachmentRefused ? "unreadable" : "complete";
}

/** Une pièce du message a été refusée à la réception (format non pris en charge, trop lourde) : jamais lue. */
export function hasRefusedAttachment(metadata: unknown): boolean {
  return String(record(metadata)?.rejected_attachment_count ?? 0) !== "0";
}

/** Dépôt sur le lien du dossier (`/contribuer`), et non une réponse par e-mail. */
export function isPortalDeposit(metadata: unknown): boolean {
  return record(metadata)?.channel === "portal";
}

/** Un autre message entrant du même dossier ; `after` : reçu après celui du fait. */
type AutoPublicationOtherMessage = {
  after: boolean;
  subject: string | null;
  bodyText: string | null;
  metadata: unknown;
};

/**
 * Verdict de Haiku tel que lu en base, validé ici (zod) : un verdict mal formé compte comme indisponible, jamais
 * comme « publier ».
 */
export const autoPublicationArbitrationSchema = z.object({
  status: z.enum(["completed", "invalid_output", "unavailable", "skipped"]),
  publish: z.boolean(),
  reason_code: z.enum(ARBITER_REASON_CODES).nullable(),
  /** Valeur jugée d'un champ numérique ; nulle pour l'occupation, jugée par `value_text`. */
  value: z
    .union([z.number().finite(), z.string().regex(/^\d{1,9}(?:\.\d{1,4})?$/u)])
    .transform(Number)
    .nullable(),
  value_text: z.string().nullish(),
  prompt_version: z.string(),
});
export type AutoPublicationArbitration = z.output<typeof autoPublicationArbitrationSchema>;

/** Données lues pour un fait candidat. `null` : la donnée n'a pas pu être lue (échec fermé). */
export type AutoPublicationInput = {
  candidate: {
    factKey: string;
    status: string;
    /** Message du fait ; comparé à celui de sa pièce. */
    messageId?: string | null;
    evidenceAssetId: string | null;
    /** Nature de la pièce du fait (`email_body` : corps du message relu par l'IA) ; null si illisible. */
    evidenceKind?: string | null;
    reviewedBy: string | null;
    proposedValue: unknown;
    metadata: unknown;
    /** Lecture qui a donné le fait (`semantic_…` : l'IA, citation retrouvée sur la page) ; fait d'une pièce. */
    extractionMethod?: string | null;
    /** Page de la pièce où le fait a été lu, et sa citation ; fait d'une pièce. */
    sourcePage?: number | null;
    evidenceExcerpt?: string | null;
  };
  message: {
    direction: string | null;
    receivedAt: string | null;
    subject: string | null;
    bodyText: string | null;
    metadata: unknown;
  } | null;
  informationCase: {
    sentAt: string | null;
    /** Type établi du destinataire (`information_agent_case_recipients`) ; null : sa réponse attend une relecture. */
    recipientType: string | null;
    status: string | null;
    metadata: unknown;
  } | null;
  /** Le destinataire du dossier est opposé, par son adresse, son identité ou sa structure ; null si illisible. */
  contactOpposed: boolean | null;
  sale: {
    propertyType: string | null;
    surfaceM2: number | null;
    appSurfaceM2: number | null;
    habitableSurfaceM2: number | null;
    carrezSurfaceM2: number | null;
    /** Nature de la surface retenue et périmètre (« land » : surface du terrain, voir `isLandOnlySurface`). */
    appSurfaceKind: string | null;
    surfaceScope: string | null;
    landSurfaceM2: number | null;
    roomsCount: number | null;
    startingPriceEur: number | null;
    occupancyStatus: string | null;
    /** `quality_flags` et `raw_payload.source_lot_selection` de la vente (vente à un seul lot). */
    qualityFlags: unknown;
    sourceLotSelection: unknown;
  } | null;
  /**
   * Analyse de la pièce d'un fait d'une pièce jointe (lue en base) : `{ found: false }` si elle n'existe pas ; null si
   * illisible ; sans objet pour un fait du corps.
   */
  attachment?: AttachmentAnalysis | null;
  /** Vente exclue de la lecture automatique des pièces ; null si illisible ; sans objet pour un fait du corps. */
  attachmentReadingExcluded?: boolean | null;
  /**
   * Nombre d'autres candidats du même message pour la même clé, quelle que soit leur valeur (toute provenance,
   * tout statut : corps et pièces). La même valeur dans le corps et dans une pièce compte aussi : la réponse dit
   * deux fois le champ, relecture humaine (règle prudente gardée le 29/11/2026).
   */
  otherCandidatesForKey: number | null;
  /** Nombre d'autres candidats en attente pour la même vente et la même clé, avec une autre valeur. */
  otherValuesForSale: number | null;
  /** Autres messages entrants du dossier, avant ou après celui du fait. */
  otherMessages: AutoPublicationOtherMessage[] | null;
  /** Dernier verdict de Haiku pour ce fait : `{ found: false }` s'il n'y en a pas ; null si illisible. */
  arbitration: { found: false } | { found: true; row: unknown } | null;
  /** Un autre fait a déjà « rempli » ce champ de la vente (simulé ou publié). */
  fieldFilledInSimulation: boolean | null;
  /**
   * Lecture du message (pièces jointes, et corps relu par l'IA), voir `messageEvidenceState` : tout lu en entier,
   * une analyse encore en cours ou à reprendre, ou une pièce qui ne sera jamais lue en entier. Null si illisible.
   */
  messageEvidence: MessageEvidenceState | null;
  /** Ce qui entoure une visite ; null si illisible ; sans objet pour un autre champ. */
  visit?: AutoPublicationVisitContext | null;
  /** Une lecture annexe a échoué (journal, vente…) : relecture, motif `input_unreadable`. */
  readFailed?: boolean;
};

/** Analyse de la pièce jointe d'un fait, telle que lue en base (`information_agent_evidence_extractions`). */
export type AttachmentAnalysis =
  | { found: false }
  | {
      found: true;
      status: string;
      documentKind: string | null;
      /** Message de la pièce : celui du fait, sinon la pièce est illisible (même règle que la base). */
      messageId: string | null;
      /** `metadata.reading` : `complete`, `model_pages`, `prompt_injection_seen`, `pv_or_lease_pages`. */
      reading: unknown;
      /** `extracted_facts` : tous les faits gardés de la pièce (règles et IA). */
      extractedFacts: unknown;
      /** `metadata.rule_signals` : valeurs des règles gardées hors des faits (cahier : occupation, type de bien). */
      ruleSignals: unknown;
      /** Dépôt du portail (`provider_attachment_id` en `portal:`), pas une pièce jointe d'un e-mail. */
      portalUpload: boolean;
    };

/** Champs dont la valeur est un nombre : ni l'occupation (liste fermée), ni la visite (créneaux). */
type NumericField = Exclude<AutoPublicationEligibleField, "occupancy_status" | "visit_information">;

/** Mise à prix plausible, quel que soit le type de bien (connu) : de 1 € à 100 millions d'euros. */
const STARTING_PRICE_RANGE: [number, number] = [...AUTO_PUBLICATION_CLOSED_LISTS.startingPriceEur];

/**
 * Bornes de plausibilité par type de bien (valeurs incluses). Un type absent de la table pour un champ :
 * valeur jamais plausible (par exemple le nombre de pièces d'un parking ou la surface habitable d'un terrain).
 */
const PLAUSIBLE_RANGES: Record<NumericField, Record<string, [number, number]>> = {
  surface_m2: {
    apartment: [9, 400],
    house: [15, 1000],
    building: [30, 10000],
    commercial: [5, 20000],
    mixed: [15, 10000],
    parking: [8, 100],
    other: [5, 5000],
  },
  land_surface_m2: {
    house: [20, 200000],
    land: [10, 5000000],
    building: [20, 200000],
    commercial: [20, 1000000],
    mixed: [20, 1000000],
    other: [10, 1000000],
  },
  rooms_count: {
    apartment: [1, 15],
    house: [1, 30],
  },
  starting_price_eur: Object.fromEntries(
    AUTO_PUBLICATION_CLOSED_LISTS.propertyTypes.map((type) => [type, STARTING_PRICE_RANGE]),
  ),
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function timestamp(value: string | null | undefined): number | null {
  if (typeof value !== "string" || !value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Valeur numérique proposée (`{ value: 65 }` ou `{ value: "65" }`), ou null si illisible. */
export function proposedNumber(proposedValue: unknown): number | null {
  const value = record(proposedValue)?.value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && /^\d{1,9}(?:[.,]\d{1,4})?$/.test(value.trim())) {
    return Number(value.trim().replace(",", "."));
  }
  return null;
}

export function isAutoPublicationEligibleField(key: string): key is AutoPublicationEligibleField {
  return (AUTO_PUBLICATION_ELIGIBLE_FIELDS as readonly string[]).includes(key);
}

/**
 * Valeur jugée d'un fait : un nombre pour les quatre champs numériques (`proposedNumber` ; mise à prix dans ses
 * bornes), l'occupation de la liste fermée que le registre tient (libre, occupé, loué), ou les créneaux d'une visite ;
 * null si illisible. Même lecture que `app_private.information_agent_auto_publication_judged_value`.
 */
export function judgedValue(
  field: AutoPublicationEligibleField,
  proposedValue: unknown,
): number | string | null {
  if (field === "starting_price_eur") {
    const price = proposedNumber(proposedValue);
    return price !== null && price >= STARTING_PRICE_RANGE[0] && price <= STARTING_PRICE_RANGE[1]
      ? price
      : null;
  }
  if (field === "visit_information") return visitSlotsOf(proposedValue)?.join(", ") ?? null;
  if (field !== "occupancy_status") return proposedNumber(proposedValue);
  const value = record(proposedValue)?.value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return (AUTO_PUBLICATION_CLOSED_LISTS.occupancyValues as readonly string[]).includes(trimmed)
    ? trimmed
    : null;
}

/**
 * Une visite ne dépend pas du type de bien : ses dates ont leurs propres conditions (`visitReasons`).
 * Valeur plausible pour le type de bien (bornes incluses, nombre de pièces entier ; occupation de la liste
 * fermée). Un type de bien inconnu (nul, « unknown » ou hors de la liste fermée) : jamais plausible, même règle
 * que la base (`information_agent_auto_publication_sale_blocks`).
 */
export function isPlausibleValue(
  field: AutoPublicationEligibleField,
  propertyType: string | null,
  value: number | string,
): boolean {
  if (field === "visit_information") return typeof value === "string";
  if (
    !propertyType ||
    !(AUTO_PUBLICATION_CLOSED_LISTS.propertyTypes as readonly string[]).includes(propertyType)
  ) {
    return false;
  }
  if (field === "occupancy_status") {
    return typeof value === "string" && judgedValue(field, { value }) === value;
  }
  if (typeof value !== "number") return false;
  const range = PLAUSIBLE_RANGES[field][propertyType];
  if (!range) return false;
  if (field === "rooms_count" && !Number.isInteger(value)) return false;
  return value >= range[0] && value <= range[1];
}

/**
 * Champ vide sur la fiche. Surface : aucune des colonnes que la fiche peut afficher (règle d'affichage
 * `getRecordedSurface` : surface retenue, habitable, Carrez) ni la surface de l'annonce, et aucune valeur,
 * même nulle ou négative, dans ces colonnes.
 */
function fieldIsEmpty(
  field: AutoPublicationEligibleField,
  sale: NonNullable<AutoPublicationInput["sale"]>,
): boolean {
  if (field === "surface_m2") {
    return (
      getRecordedSurface({
        app_surface_m2: sale.appSurfaceM2,
        habitable_surface_m2: sale.habitableSurfaceM2,
        carrez_surface_m2: sale.carrezSurfaceM2,
      }) == null &&
      [sale.surfaceM2, sale.appSurfaceM2, sale.habitableSurfaceM2, sale.carrezSurfaceM2].every(
        (value) => value == null,
      )
    );
  }
  if (field === "land_surface_m2") {
    // Terrain nu : la fiche affiche la surface retenue comme surface du terrain quand celle du terrain
    // manque (règle d'affichage `getDisplaySurface`) ; le champ n'est alors pas vide.
    return (
      sale.landSurfaceM2 == null &&
      getDisplaySurface({
        property_type: sale.propertyType,
        app_surface_m2: sale.appSurfaceM2,
        app_surface_kind: sale.appSurfaceKind,
        surface_scope: sale.surfaceScope,
        habitable_surface_m2: sale.habitableSurfaceM2,
        carrez_surface_m2: sale.carrezSurfaceM2,
        land_surface_m2: sale.landSurfaceM2,
        rooms_count: sale.roomsCount,
      }).kind !== "land"
    );
  }
  if (field === "starting_price_eur") return sale.startingPriceEur == null;
  // Une visite s'ajoute à celles de la fiche : `visitReasons` les compare.
  if (field === "visit_information") return true;
  // Une occupation « inconnue » n'est pas affichée : la case est vide (même règle que la base).
  if (field === "occupancy_status") {
    return sale.occupancyStatus == null || sale.occupancyStatus === "unknown";
  }
  return sale.roomsCount == null;
}

/**
 * Un message traité sans motif de relecture bloquant : traité sans motif, ou en relecture pour le seul motif
 * générique ; pour un autre message du dossier, une réponse automatique ignorée aussi.
 */
function processedForPublication(metadata: unknown, ownMessage: boolean): boolean {
  const processing = record(record(metadata)?.inbound_processing);
  if (!processing) {
    // Un dépôt sur le lien du dossier n'a pas de traitement de réception : il n'arrête pas la réponse par e-mail (ses
    // valeurs contraires, sa demande de ne pas publier et ses pièces non lues, si). Même règle que la base.
    return !ownMessage && isPortalDeposit(metadata);
  }
  if (processing.status === "completed") return processing.reason == null;
  if (processing.status === "review") {
    return (
      typeof processing.reason === "string" &&
      NON_BLOCKING_INBOUND_REVIEW_REASONS.has(processing.reason)
    );
  }
  return !ownMessage && isIgnoredAutomaticReply(metadata);
}

/**
 * Ce qui empêche de tenir un message pour une réponse e-mail sûre : écrite par l'adresse contactée à l'adresse à jeton
 * du dossier, DKIM et DMARC « pass », traitée sans motif de relecture bloquant. Vide : rien. Lu aussi par le
 * remerciement automatique (`thank-you-policy.ts`).
 */
export function emailReplyRefusals(message: {
  direction: string | null;
  metadata: unknown;
}): Array<
  | "not_email_reply"
  | "sender_not_contacted_address"
  | "sender_not_authenticated"
  | "reply_in_review"
> {
  const metadata = record(message.metadata);
  const channel = metadata?.channel;
  const authentication = record(metadata?.sender_authentication);
  const refusals: ReturnType<typeof emailReplyRefusals> = [];
  if (
    message.direction !== "inbound" ||
    metadata?.imported_manually !== false ||
    (channel !== undefined && channel !== "email")
  ) {
    refusals.push("not_email_reply");
  }
  if (metadata?.sender_matches_recipient !== true) refusals.push("sender_not_contacted_address");
  if (authentication?.dkim !== "pass" || authentication?.dmarc !== "pass") {
    refusals.push("sender_not_authenticated");
  }
  if (!processedForPublication(metadata, true)) refusals.push("reply_in_review");
  return refusals;
}

/** Une adresse de la structure contactée écrit pour elle (`sender_same_structure`, posé à la réception). */
function isSameStructureSender(metadata: unknown): boolean {
  return record(metadata)?.sender_same_structure === true;
}

/** Réponse automatique (absence, accusé de réception), ignorée à la réception : ce n'est pas une réponse. */
export function isIgnoredAutomaticReply(metadata: unknown): boolean {
  const processing = record(record(metadata)?.inbound_processing);
  return processing?.status === "ignored" && processing.reason === "auto_reply";
}

/** Un administrateur a traité ce message comme une opposition ou une erreur de destinataire. */
export function isHandledAsRefusal(metadata: unknown): boolean {
  const action = record(metadata)?.admin_handled_action;
  return action === "record_opposition" || action === "wrong_recipient";
}

/**
 * Vente à un seul lot : ni le signal `multi_lot_sale`, ni une sélection de lot dans l'annonce. Même règle que la
 * RPC de publication et la décision automatique du registre (migration 20261211100000), plus stricte que
 * `saleLotContext` (une sélection, même incomplète, suffit).
 */
export function isSingleLotSale(qualityFlags: unknown, sourceLotSelection: unknown): boolean {
  const flags = Array.isArray(qualityFlags) ? qualityFlags : [];
  return !flags.includes("multi_lot_sale") && sourceLotSelection == null;
}

/** Dossier ouvert à la publication : répondu ou en relecture, sans opposition reçue. */
export function caseOpenForPublication(status: string | null, metadata: unknown): boolean {
  return (
    (status === "replied" || status === "review") &&
    record(metadata)?.last_inbound_contact_opposed !== true
  );
}

function textOf(parts: Array<string | null>): string {
  return parts.filter((part): part is string => typeof part === "string").join("\n");
}

/** Demande de ne pas publier, dans l'objet ou le corps entier, mention de pied de message comprise. */
function asksNotToPublish(message: { subject: string | null; bodyText: string | null }): boolean {
  return mentionsDoNotPublish(textOf([message.subject, message.bodyText]));
}

/** Un dépôt n'est pas passé par les contrôles de la réception : son texte est contrôlé ici. */
function depositNeedsReview({ bodyText, metadata }: AutoPublicationOtherMessage): boolean {
  return (
    isPortalDeposit(metadata) &&
    bodyText !== null &&
    (detectPossiblePromptInjection(bodyText) ||
      detectSaleStatusChange(bodyText) ||
      detectWrongRecipientSignal(bodyText) !== null ||
      detectOptOutAnywhere(bodyText) ||
      detectPossibleInformationAgentContactOptOut(bodyText))
  );
}

/**
 * Décision pour un fait, sans les plafonds (voir `planAutoPublicationDecisions`). Rend tous les motifs de
 * refus trouvés, dans l'ordre des conditions.
 */
export function decideAutoPublication(input: AutoPublicationInput): AutoPublicationDecision {
  const reasons = new Set<AutoPublicationReason>();
  const { candidate, message, informationCase, sale } = input;
  if (input.readFailed) reasons.add("input_unreadable");

  // Champ de la liste fermée et candidat ouvert.
  const field = isAutoPublicationEligibleField(candidate.factKey) ? candidate.factKey : null;
  if (!field) reasons.add("field_not_eligible");
  if (candidate.status !== "pending" || candidate.reviewedBy !== null) {
    reasons.add("candidate_not_pending");
  }

  // 1. Réponse e-mail du professionnel contacté ou de sa structure, authentifiée, dans le délai.
  const messageMetadata = record(message?.metadata);
  if (!message || !messageMetadata) {
    reasons.add("input_unreadable");
  } else {
    for (const reason of emailReplyRefusals(message)) {
      if (reason === "sender_not_contacted_address" && isSameStructureSender(messageMetadata)) {
        continue;
      }
      reasons.add(reason);
    }
    if (typeof message.bodyText !== "string") {
      reasons.add("input_unreadable");
    } else {
      // Objet et corps : une consigne ou une demande de ne pas publier peut être dans l'objet.
      const text = textOf([message.subject, message.bodyText]);
      if (text.length > AUTO_PUBLICATION_MAX_ANALYZED_TEXT_CHARS) {
        reasons.add("input_unreadable");
      } else {
        if (detectPossiblePromptInjection(text)) reasons.add("possible_manipulation");
        if (asksNotToPublish(message)) reasons.add("do_not_publish_requested");
      }
    }
  }
  const receivedAt = timestamp(message?.receivedAt);
  const sentAt = timestamp(informationCase?.sentAt);
  if (!informationCase || receivedAt === null || sentAt === null) {
    reasons.add("input_unreadable");
  } else if (receivedAt < sentAt || receivedAt - sentAt >= REPLY_WINDOW_MS) {
    reasons.add("reply_outside_window");
  }
  if (informationCase && !informationCase.recipientType) reasons.add("recipient_not_established");
  if (
    informationCase &&
    !caseOpenForPublication(informationCase.status, informationCase.metadata)
  ) {
    reasons.add("case_not_replied");
  }
  if (input.contactOpposed === null) reasons.add("input_unreadable");
  else if (input.contactOpposed) reasons.add("contact_opposed");

  // Autres messages du dossier : en relecture bloquante, en cours, opposés ou qui demandent de ne pas publier.
  if (
    input.otherMessages === null ||
    input.otherMessages.some(
      (other) =>
        textOf([other.subject, other.bodyText]).length > AUTO_PUBLICATION_MAX_ANALYZED_TEXT_CHARS,
    )
  ) {
    reasons.add("input_unreadable");
  } else {
    for (const other of input.otherMessages) {
      if (
        !processedForPublication(other.metadata, false) ||
        isHandledAsRefusal(other.metadata) ||
        asksNotToPublish(other) ||
        depositNeedsReview(other)
      ) {
        reasons.add(other.after ? "later_message_in_case" : "other_message_in_case");
      }
    }
  }

  // 2. Corps du message lu par les règles (jamais l'IA seule), ou pièce jointe aux conditions de la pièce.
  const value = field ? judgedValue(field, candidate.proposedValue) : null;
  if (candidate.evidenceAssetId !== null) {
    if (candidate.evidenceKind === "email_body") reasons.add("semantic_only_body");
    else if (candidate.evidenceKind == null) reasons.add("input_unreadable");
    else {
      if (input.attachmentReadingExcluded == null) reasons.add("input_unreadable");
      else if (input.attachmentReadingExcluded) reasons.add("attachment_reading_excluded");
      for (const reason of attachmentReasons(input, value)) reasons.add(reason);
    }
  }
  if (!record(candidate.metadata)) reasons.add("input_unreadable");
  if (field === "visit_information") {
    for (const reason of visitFactReasons(input)) reasons.add(reason);
  }
  // Tout le message est lu en entier : une pièce jointe encore à lire peut contredire le corps ; une pièce illisible
  // ou lue en partie renvoie à la relecture humaine.
  if (input.messageEvidence === null) reasons.add("input_unreadable");
  else if (input.messageEvidence === "pending") reasons.add("evidence_pending");
  else if (input.messageEvidence === "unreadable") reasons.add("attachment_unreadable");

  // 3. Aucune autre valeur pour ce champ, ni dans la réponse ni pour la vente.
  if (input.otherCandidatesForKey === null) reasons.add("input_unreadable");
  else if (input.otherCandidatesForKey > 0) reasons.add("other_value_in_reply");
  if (input.otherValuesForSale === null) reasons.add("input_unreadable");
  else if (input.otherValuesForSale > 0) reasons.add("other_value_for_sale");

  // 4. Champ vide sur la fiche, valeur plausible pour le type de bien, vente à un seul lot.
  if (!sale) {
    reasons.add("input_unreadable");
  } else {
    if (field) {
      if (!fieldIsEmpty(field, sale)) reasons.add("field_not_empty");
      if (value === null || !isPlausibleValue(field, sale.propertyType, value)) {
        reasons.add("implausible_value");
      }
    }
    if (!isSingleLotSale(sale.qualityFlags, sale.sourceLotSelection)) {
      reasons.add("multi_lot_sale");
    }
  }
  if (input.fieldFilledInSimulation === null) reasons.add("input_unreadable");
  else if (input.fieldFilledInSimulation) reasons.add("field_already_filled_in_simulation");

  // 5. Verdict de Haiku : « publier », pour cette valeur, avec le prompt courant.
  const arbitration = readArbitration(input.arbitration);
  if (arbitration === "unreadable") reasons.add("input_unreadable");
  else if (arbitration === "invalid") reasons.add("arbiter_unavailable");
  else if (
    arbitration === null ||
    arbitration.prompt_version !== AUTO_PUBLICATION_ARBITER_VERSION
  ) {
    reasons.add("arbiter_pending");
  } else if (arbitration.status === "skipped") reasons.add("arbiter_skipped");
  else if (arbitration.status !== "completed") reasons.add("arbiter_unavailable");
  else if (!arbitration.publish) reasons.add("arbiter_declined");
  else if (
    value === null ||
    (typeof value === "number" ? arbitration.value : arbitration.value_text) !== value
  ) {
    reasons.add("arbiter_value_mismatch");
  }

  if (reasons.size === 0) return { outcome: "would_publish", reasons: [] };
  return { outcome: "review", reasons: [...reasons] };
}

/** Une visite vient du corps, sans aucun doute de lecture, et répond à ses propres conditions. */
function visitFactReasons({ candidate, visit }: AutoPublicationInput): AutoPublicationReason[] {
  const reasons: AutoPublicationReason[] = [];
  if (candidate.evidenceAssetId !== null) reasons.push("attachment_source");
  if (hasReviewReasons(candidate.metadata)) reasons.push("statement_review_reason");
  const slots = visitSlotsOf(candidate.proposedValue);
  if (!visit) reasons.push("input_unreadable");
  else if (slots) reasons.push(...visitReasons(slots, visit));
  return reasons;
}

/** Motif de relecture posé par la lecture sur le fait ; une liste illisible en est un. */
function hasReviewReasons(metadata: unknown): boolean {
  const reasons = record(metadata)?.review_reasons;
  return reasons !== undefined && !(Array.isArray(reasons) && reasons.length === 0);
}

/**
 * Conditions d'un fait d'une pièce jointe (décision du propriétaire du 29/11/2026), mêmes conditions que la base
 * (`app_private.information_agent_auto_publication_source_blocks`) : pièce du message du fait, d'une réponse par
 * e-mail (pas un dépôt du portail), lue EN ENTIER par l'IA, page source comprise ; fait lu par l'IA, citation
 * retrouvée sur la page, sans motif de relecture de la lecture ; pièce d'un type de la liste fermée ; page source hors
 * d'une annexe procès-verbal ou bail (`sourcePageInPvOrLease`) ; aucune consigne adressée à un modèle (pièce ou citation) ;
 * aucun particulier nommé dans la citation (le détecteur ne lit que la citation, jamais tout le texte d'un cahier) ;
 * aucune autre valeur pour ce champ dans la pièce, valeurs des règles gardées hors des faits comprises, sauf une
 * valeur lue sur une page exclue de la pièce (`pageExcludedFromPiece`, 30/11/2026). Une analyse
 * illisible : `input_unreadable` ; absente : la pièce n'est pas lue.
 */
function attachmentReasons(
  input: AutoPublicationInput,
  value: number | string | null,
): AutoPublicationReason[] {
  const { attachment, candidate } = input;
  if (attachment === null || attachment === undefined) return ["input_unreadable"];
  if (!attachment.found) return ["attachment_unreadable"];
  const reasons: AutoPublicationReason[] = [];
  if (!candidate.messageId || attachment.messageId !== candidate.messageId) {
    reasons.push("input_unreadable");
  }
  const reading = record(attachment.reading);
  const modelPages = Array.isArray(reading?.model_pages) ? reading.model_pages : [];
  if (
    attachment.status !== "completed" ||
    reading?.complete !== true ||
    typeof candidate.sourcePage !== "number" ||
    !modelPages.includes(candidate.sourcePage)
  ) {
    reasons.push("attachment_unreadable");
  }
  if (attachment.portalUpload) reasons.push("not_email_reply");
  const citation = typeof candidate.evidenceExcerpt === "string" ? candidate.evidenceExcerpt : "";
  if (!(candidate.extractionMethod ?? "").startsWith("semantic") || !citation.trim()) {
    reasons.push("semantic_not_confirmed");
  }
  if (
    attachment.documentKind === null ||
    !(AUTO_PUBLICATION_CLOSED_LISTS.documentKinds as readonly string[]).includes(
      attachment.documentKind,
    )
  ) {
    reasons.push("attachment_kind_excluded");
  }
  if (sourcePageInPvOrLease(reading, candidate.sourcePage, citation)) {
    reasons.push("source_page_in_pv_or_lease");
  }
  if (sourcePageInControlSample(reading, candidate.sourcePage)) {
    reasons.push("source_page_in_control_sample");
  }
  if (hasReviewReasons(candidate.metadata)) reasons.push("statement_review_reason");
  if (reading?.prompt_injection_seen !== false || detectPossiblePromptInjection(citation)) {
    reasons.push("possible_manipulation");
  }
  if (namesPrivatePerson(citation)) reasons.push("private_person_named");
  const field = candidate.factKey;
  const signals = attachment.ruleSignals ?? [];
  if (
    value !== null &&
    isAutoPublicationEligibleField(field) &&
    (!Array.isArray(attachment.extractedFacts) ||
      !Array.isArray(signals) ||
      [...attachment.extractedFacts, ...signals].some((fact) => {
        const item = record(fact);
        return (
          item?.fact_key === field &&
          judgedValue(field, item.proposed_value) !== value &&
          !pageExcludedFromPiece(reading, item.source_page, field)
        );
      }))
  ) {
    reasons.push("other_value_in_reply");
  }
  return reasons;
}

const LEASE_PARTY = /\b(?:preneur|bailleur)s?\b/i;
const NAMED_OCCUPANT =
  /(?:[Ll]ocataire|[Oo]ccupant|[Oo]ccupée?|[Ll]ouée?)s?[^.;]{0,40}?(?:M\.|Mme|Mlle|Monsieur|Madame|Mademoiselle)\s+[A-ZÀ-ÖØ-Ý]/u;

/** Liste de numéros de page, ou null si illisible. */
function pageList(value: unknown): number[] | null {
  return Array.isArray(value) && value.every((page) => Number.isInteger(page))
    ? (value as number[])
    : null;
}

/**
 * Valeur d'une annexe procès-verbal ou bail, ou dans le doute (revue juridique du 29/11/2026 ; CPCE, art. R. 322-10 :
 * le procès-verbal de description est annexé au cahier). Trois garde-fous lus par le worker sur le texte brut de
 * chaque page : la page source doit être avant le premier titre d'annexes (`reading.first_annex_page`, nul sans
 * titre) ; aucune page à ou avant elle ne porte un titre de procès-verbal ou de bail ni le vocabulaire du corps d'un
 * procès-verbal (`reading.pv_or_lease_pages`) ; aucun occupant nommé sur la page (`reading.named_occupant_pages`).
 * Bloquent aussi : une citation qui porte le vocabulaire d'un bail (preneur, bailleur, locataire ou occupant nommé),
 * une page source inconnue, une lecture des annexes absente ou illisible. « Bail » et « loué » seuls ne bloquent pas :
 * c'est la clause d'occupation du cahier. Même règle que la base
 * (`app_private.information_agent_auto_publication_outside_annexes`) et le worker Python
 * (`source_page_in_pv_or_lease`), mêmes cas de test.
 */
export function sourcePageInPvOrLease(
  reading: Record<string, unknown> | null,
  sourcePage: number | null | undefined,
  citation: string,
): boolean {
  if (typeof sourcePage !== "number" || !Number.isInteger(sourcePage) || !reading) return true;
  if (!("first_annex_page" in reading)) return true;
  const first = reading.first_annex_page;
  if (first !== null && (!Number.isInteger(first) || (first as number) <= sourcePage)) return true;
  const annexes = pageList(reading.pv_or_lease_pages);
  const named = pageList(reading.named_occupant_pages);
  if (!annexes || !named) return true;
  if (annexes.some((page) => page <= sourcePage) || named.includes(sourcePage)) return true;
  return LEASE_PARTY.test(citation) || NAMED_OCCUPANT.test(citation);
}

/**
 * Champs dont une autre valeur lue sur une page de procès-verbal, de bail ou d'occupant nommé ne bloque pas une valeur
 * de la même pièce ; jamais l'occupation : toute autre occupation de la pièce bloque, quelle que soit sa page (revue
 * de sécurité du 30/11/2026).
 */
const OTHER_VALUE_PAGE_FIELDS: readonly string[] = [
  "surface_m2",
  "land_surface_m2",
  "rooms_count",
  "starting_price_eur",
];

/**
 * Une autre valeur de ce champ lue sur cette page de la pièce ne contredit pas une valeur de la même pièce (« autre
 * valeur dans la pièce », « autre fait du message ») : champ numérique (jamais l'occupation), lecture des annexes
 * présente et lisible, page listée dans `pv_or_lease_pages` (procès-verbal, bail) ou `named_occupant_pages`. Une autre
 * page d'annexe (attestation Carrez des diagnostics) compte toujours. Même règle que la base
 * (`app_private.information_agent_auto_publication_excluded_page`) et le worker Python (`page_excluded_from_piece`),
 * mêmes cas de test.
 */
export function pageExcludedFromPiece(
  readingValue: unknown,
  page: unknown,
  factKey: unknown,
): boolean {
  const reading = record(readingValue);
  if (
    typeof factKey !== "string" ||
    !OTHER_VALUE_PAGE_FIELDS.includes(factKey) ||
    reading === null ||
    !("first_annex_page" in reading) ||
    typeof page !== "number" ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 1000
  ) {
    return false;
  }
  const annexes = pageList(reading.pv_or_lease_pages);
  const named = pageList(reading.named_occupant_pages);
  return annexes !== null && named !== null && (annexes.includes(page) || named.includes(page));
}

/**
 * Page de l'échantillon de contrôle du filtre des pages (`reading.page_filter.sample`) : jamais publiée ; une lecture
 * filtrée dont l'échantillon est illisible est refusée aussi. Même règle que la base (`source_blocks`) et le test à
 * blanc Python (`source_page_in_control_sample`).
 */
export function sourcePageInControlSample(readingValue: unknown, sourcePage: unknown): boolean {
  const reading = record(readingValue);
  if (reading?.scope !== "filtered_v1") return false;
  const sample = record(reading.page_filter)?.sample;
  return !Array.isArray(sample) || sample.includes(sourcePage);
}

/** Verdict lu : absent (null), illisible (lecture en échec), invalide (forme refusée par zod) ou validé. */
function readArbitration(
  arbitration: AutoPublicationInput["arbitration"],
): AutoPublicationArbitration | null | "unreadable" | "invalid" {
  if (arbitration === null) return "unreadable";
  if (!arbitration.found) return null;
  const parsed = autoPublicationArbitrationSchema.safeParse(arbitration.row);
  return parsed.success ? parsed.data : "invalid";
}

/** Libellé lisible du motif d'un verdict de Haiku ; un code inconnu reste signalé. */
export function autoPublicationArbiterReasonLabel(reason: string | null): string | null {
  if (reason === null) return null;
  return Object.hasOwn(AUTO_PUBLICATION_ARBITER_REASON_LABELS, reason)
    ? AUTO_PUBLICATION_ARBITER_REASON_LABELS[reason as AutoPublicationArbiterReason]
    : "motif non reconnu";
}

export type AutoPublicationPlanItem = {
  factId: string;
  caseId: string;
  saleId: string;
  factKey: string;
  input: AutoPublicationInput;
};

/**
 * État de la simulation hors du lot à décider. Un fait déjà « publié » en simulation un jour antérieur
 * (dernière décision « aurait été publié » avant aujourd'hui, heure de Paris) sort du lot : il a été compté
 * dans le plafond de son jour, il compte dans celui de son dossier et son champ est rempli.
 */
export type AutoPublicationCounters = {
  /** Faits hors du lot « publiés » aujourd'hui (heure de Paris). */
  today: number;
  /** Faits hors du lot « publiés », par dossier, toutes dates. */
  byCase: ReadonlyMap<string, number>;
  /** Champs déjà remplis par un fait hors du lot, clé `filledFieldKey`. */
  filled: ReadonlySet<string>;
};

/** Une vente a plusieurs visites : seule la même visite « remplit » le champ deux fois. */
function filledFieldKey(item: Pick<AutoPublicationPlanItem, "saleId" | "factKey" | "input">) {
  const field = `${item.saleId}:${item.factKey}`;
  return item.factKey === "visit_information"
    ? `${field}:${judgedValue(item.factKey, item.input.candidate.proposedValue)}`
    : field;
}

/**
 * Décisions d'un lot de faits, dans l'ordre donné (le plus ancien d'abord), avec les plafonds : un fait qui
 * passerait toutes les conditions devient « relecture » si le plafond du jour ou du dossier est atteint.
 * Les compteurs et les champs remplis avancent au fil du lot. Chaque décision n'est calculée qu'à la demande
 * (générateur) : l'appelant vérifie son budget de temps avant de demander la suivante.
 */
export function* planAutoPublicationDecisions(
  items: AutoPublicationPlanItem[],
  counters: AutoPublicationCounters | null,
): Generator<
  { item: AutoPublicationPlanItem; decision: AutoPublicationDecision },
  void,
  undefined
> {
  let today = counters?.today ?? 0;
  const byCase = new Map(counters?.byCase ?? []);
  const filled = new Set(counters?.filled ?? []);
  for (const item of items) {
    const fieldKey = filledFieldKey(item);
    const base = decideAutoPublication({
      ...item.input,
      readFailed: item.input.readFailed || counters === null,
      fieldFilledInSimulation:
        item.input.fieldFilledInSimulation === null ? null : filled.has(fieldKey),
    });
    if (base.outcome !== "would_publish") {
      yield { item, decision: base };
      continue;
    }
    const reasons: AutoPublicationReason[] = [];
    if (today >= AUTO_PUBLICATION_DAILY_CAP) reasons.push("daily_cap_reached");
    if ((byCase.get(item.caseId) ?? 0) >= AUTO_PUBLICATION_CASE_CAP) {
      reasons.push("case_cap_reached");
    }
    if (reasons.length) {
      yield { item, decision: { outcome: "review", reasons } };
      continue;
    }
    today += 1;
    byCase.set(item.caseId, (byCase.get(item.caseId) ?? 0) + 1);
    filled.add(fieldKey);
    yield { item, decision: base };
  }
}

/** Libellés lisibles des motifs ; un code inconnu reste signalé. */
export function autoPublicationReasonLabels(reasons: readonly string[]): string[] {
  return [
    ...new Set(
      reasons.map((reason) =>
        Object.hasOwn(AUTO_PUBLICATION_REASON_LABELS, reason)
          ? AUTO_PUBLICATION_REASON_LABELS[reason as AutoPublicationReason]
          : "motif non reconnu",
      ),
    ),
  ];
}
