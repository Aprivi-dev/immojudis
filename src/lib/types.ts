export type AuctionSale = {
  /**
   * Completeness tier of the listing (1 = well documented, 0 = otherwise or not yet evaluated).
   * Only the tier is public: the numeric score and its inputs never leave the database.
   */
  completeness_tier?: number | null;
  /** Number of case documents; published to free accounts, which do not receive the documents. */
  document_count?: number | null;
  /** Signed-out page only: number of photos of the full listing. */
  photo_count?: number | null;
  /**
   * Signed-out page only: date of the last change of a visible field of the listing (price, date,
   * status, address, surface, rooms, photo). Absent or null when no change has been seen: no date is
   * published then. Never the technical `updated_at` of the row, which moves with every collection run.
   */
  content_changed_at?: string | null;
  /** Signed-out page only: visits are announced (their text may name the address). */
  has_visit_dates?: boolean | null;
  /**
   * Signed-out page only: the starting price against the local market (DVF) in three bands, never a
   * figure (`get_public_sale_market_gap_band`). Absent when there is nothing reliable to say.
   */
  market_gap_band?:
    | "under"
    | "near"
    | "above"
    | "occupied"
    | "occupancy_unknown"
    | "partial_rights"
    | "insufficient_surface"
    | "insufficient_type"
    | "insufficient"
    | null;
  /**
   * Signed-out page only: the sale is a published « Pépite » (`get_public_sale_pepite`, mode « on »
   * only). Present and true, or absent: never an amount.
   */
  pepite?: boolean;
  /**
   * With `pepite`: the sale's position is inside a flood prevention plan perimeter (PPRi): short mention
   * « zonage à vérifier » (`list_public_pepite_flood_exposed_ids`). Present and true, or absent: never an amount.
   */
  pepiteFloodExposed?: boolean;
  /**
   * Signed-out page only: name of the source the listing comes from (`get_public_sale_source_name`),
   * only when it is one of the known sources. Absent otherwise.
   */
  source_label?: string | null;
  /**
   * Keys whose displayed value was sent by the prosecuting lawyer, still unchanged
   * (`get_public_sale_reply_fact_sources`): key, reception day, publication mode and quality only. Absent when
   * there is none.
   */
  lawyer_fact_sources?: LawyerFactSource[];
  /**
   * Displayed columns whose value was read automatically in a piece of the case, still unchanged
   * (`get_public_sale_document_fact_sources`): column, type of the piece, page and digest of its address
   * only. Absent when there is none.
   */
  document_fact_sources?: DocumentFactSource[];
  /**
   * Pièces transmises par l'avocat poursuivant, mentionnées sans fichier (`get_sale_lawyer_pieces`), pour un
   * compte qui reçoit les pièces de la vente seulement. Absent sinon.
   */
  lawyer_pieces?: LawyerPiece[];
  /**
   * Visite et DPE reçus par e-mail et acceptés par une personne (`get_sale_accepted_reply_facts`), pour un compte
   * qui reçoit les pièces de la vente seulement. Absent sinon.
   */
  accepted_reply_facts?: AcceptedReplyFacts;
  source_checks?: Record<string, { checked_at?: string }> | null;
  source_conflicts?: Array<{
    field?: string;
    selected?: string;
    alternative?: string;
    selected_source?: string;
    alternative_source?: string;
  }> | null;
  analysis_status?: string | null;
  source_presence?: Record<
    string,
    {
      state?: string;
      availability?: string;
      checked_at?: string;
      attempted_at?: string;
      run_id?: string;
      [key: string]: unknown;
    }
  > | null;
  id: string;
  title: string | null;
  description: string | null;
  source_description: string | null;
  llm_display_description: string | null;
  about_description: string | null;
  city: string | null;
  department: string | null;
  postal_code: string | null;
  address: string | null;
  tribunal: string | null;
  tribunal_code: string | null;
  tribunal_name: string | null;
  tribunal_city: string | null;
  sale_venue_type?: SaleVenueType | null;
  sale_legal_framework?: SaleLegalFramework | null;
  sale_verification_status?: SaleVerificationStatus | null;
  sale_procedure?: Record<string, unknown> | null;
  property_type: string | null;
  starting_price_eur: number | null;
  sale_date: string | null;
  visit_dates: unknown;
  lawyer_name: string | null;
  lawyer_contact: string | null;
  adjudication_price_eur: number | null;
  latitude: number | null;
  longitude: number | null;
  occupancy_status: string | null;
  habitable_surface_m2: number | null;
  carrez_surface_m2: number | null;
  land_surface_m2: number | null;
  app_surface_m2: number | null;
  app_surface_kind: string | null;
  surface_scope: string | null;
  surface_source: string | null;
  surface_confidence: number | null;
  surface_evidence: string | null;
  /**
   * La relecture IA retient la surface : elle n'est pas « non publiée », aucune surface présumée
   * (pièces, studio) ne la remplace (`getSaleSurface`, `getMarketValuationSurfaces`). Posé sur les
   * copies vidées par la relecture, jamais en base : `saleForAiReviewDisplay` (fiche, et côté serveur
   * plafond et pépites via `assessSaleCeilingInputs`) et `saleForSearchReview` (cartes et lignes de
   * la liste, bulle de la carte).
   */
  surface_withheld?: boolean;
  rooms_count: number | null;
  bedrooms_count: number | null;
  bathrooms_count: number | null;
  parking_count: number | null;
  has_garden: boolean | null;
  has_terrace: boolean | null;
  has_garage: boolean | null;
  has_pool: boolean | null;
  has_air_conditioning: boolean | null;
  has_double_glazing: boolean | null;
  investment_score: number | null;
  investment_summary: string | null;
  score_version: string | null;
  score_confidence: number | null;
  score_factors: SaleScoreFactor[] | null;
  premium_readiness_score?: number | null;
  premium_readiness_status?: "unassessed" | "internal_only" | "needs_enrichment" | "premium_ready";
  premium_readiness_policy_version?: string | null;
  premium_readiness_factors?: Record<string, unknown> | null;
  premium_readiness_blockers?: string[] | null;
  premium_readiness_missing_fields?: string[] | null;
  premium_readiness_evaluated_at?: string | null;
  risk_notes: string | null;
  source_name: string | null;
  source_url: string | null;
  primary_source: string | null;
  source_urls: unknown;
  /**
   * Source evidence retained for detail views. The completeness calculator
   * only trusts typed facts under `source_property_features` or
   * `source_field_observations` when their evidence contract is valid.
   */
  raw_payload?: unknown | null;
  source_blocks: Record<string, unknown> | null;
  source_blocks_by_source: Record<string, Record<string, unknown>> | null;
  dedupe_confidence: string | null;
  quality_flags: unknown;
  /**
   * Précision du point (`address`, `parcel`, `street`, `municipality`…), exposée par les vues de
   * ventes (`raw_payload->>'geo_precision'`). Absente ou null : précision inconnue, donc pas de vue
   * aérienne tournante.
   */
  location_precision?: string | null;
  /**
   * L'annonce mentionne une nue-propriété, un usufruit ou une quote-part : ni rendement, ni écart au marché, ni prix
   * au m² (`salePricePerM2`, `estimateSaleGrossYieldPct`). Servi par les vues du catalogue ; absent ailleurs (résumé
   * public, base sans la colonne). Faux ou absent : aucune mention connue, jamais « pleine propriété ».
   */
  partial_rights?: boolean | null;
  /**
   * Nouvelle date d'une vente reportée, quand l'annonce ou une réponse acceptée la donne ; vide sinon, et `sale_date`
   * peut alors être l'ancienne. Servie par les vues du catalogue. À afficher par `postponed-sale.ts`.
   */
  postponed_new_date?: string | null;
  /**
   * Conditions d'une vente notariale lues par le pipeline (procédure, honoraires de négociation,
   * garantie…), liste blanche `app_private.public_sale_conditions`. Servie par la vue de la fiche
   * (Analyse) et par la vue des ventes débloquées ; absente pour un compte Découverte.
   */
  sale_conditions?: Record<string, unknown> | null;
  documents: unknown;
  documents_rich: SaleDocumentRich[] | null;
  media: SaleMedia[] | null;
  risks: SaleRisk[] | null;
  status: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type SaleVenueType = "tribunal" | "notary" | "state" | "online" | "unknown";

export type SaleLegalFramework =
  | "judicial_seizure"
  | "judicial_partition"
  | "insolvency"
  | "voluntary_notarial"
  | "state_sale"
  | "unknown";

export type SaleVerificationStatus = "verified" | "cross_checked" | "pending" | "conflict";

export type SaleFilters = {
  min_sale_date?: string;
  max_sale_date?: string;
  sale_venue_type?: Exclude<SaleVenueType, "online">;
  department?: string;
  departments?: string[];
  city?: string;
  postal_code?: string;
  tribunal?: string;
  property_type?: string;
  property_types?: string[];
  min_price?: number;
  max_price?: number;
  min_surface?: number;
  max_surface?: number;
  min_bedrooms?: number;
  min_bathrooms?: number;
  occupancy_status?: string;
  min_score?: number;
  tribunal_code?: string;
  status_in?: string[];
  keywords?: string;
  viewport?: {
    north: number;
    south: number;
    east: number;
    west: number;
  };
  // Client-side advanced filters
  max_price_per_m2?: number;
  min_yield_pct?: number;
  around_address?: string;
  around_radius_km?: number;
  only_new?: boolean;
  /** Sales created or modified at or after this instant (ISO timestamp). */
  updated_since?: string;
  /** Only these sales (at most 100 identifiers per read: they travel in the request address). */
  ids?: string[];
};

const SORT_KEYS = [
  "date_asc",
  "date_desc",
  "price_asc",
  "price_desc",
  "completeness_desc",
  "score_desc",
  "surface_desc",
  "beds_desc",
] as const;

export type SortKey = (typeof SORT_KEYS)[number];

export function asFiniteNumber(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export type UserAlert = {
  id: string;
  user_id: string;
  name: string;
  department: string | null;
  city: string | null;
  property_type: string | null;
  max_price_eur: number | null;
  min_surface_m2: number | null;
  occupancy_status: string | null;
  min_investment_score: number | null;
  max_price_per_m2: number | null;
  min_yield_pct: number | null;
  min_market_discount_pct: number | null;
  dpe_classes: string[];
  require_house_with_land: boolean;
  alert_frequency: "instant" | "daily" | "weekly";
  /**
   * Repassage automatique en hebdomadaire à la fin de l'essai (C1) : l'alerte redevient quotidienne
   * quand le compte retrouve un droit Analyse durable. Absent si la migration n'est pas appliquée.
   */
  frequency_downgraded_at?: string | null;
  last_evaluated_at: string | null;
  last_match_count: number;
  advanced_criteria: Record<string, unknown>;
  is_active: boolean;
  watched_zone_id: string | null;
  created_at: string;
  updated_at: string;
};

export type UserWatchedZone = {
  id: string;
  user_id: string;
  name: string;
  zone_kind: "department" | "city" | "postal_code" | "radius" | "custom";
  department: string | null;
  city: string | null;
  postal_code_prefix: string | null;
  center_lat: number | null;
  center_lng: number | null;
  radius_km: number | null;
  alert_defaults: Record<string, unknown>;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type SaleDocument = {
  url: string;
  name?: string;
  type?: string;
};

export type SaleDocumentRich = {
  url: string;
  label: string | null;
  type: string | null;
  document_type?: string | null;
  extraction_status: string | null;
  download_status?: string | null;
  docling_status?: string | null;
  text_chars?: number | null;
};

/**
 * Copie hébergée par Immojudis d'une photo (bucket public `sale-photos`, WebP 640 px et 1600 px).
 * Les chemins sont relatifs au bucket ; `width` et `height` sont ceux de l'original.
 */
export type SaleMediaMirror = {
  path640: string;
  path1600: string | null;
  width: number;
  height: number;
};

export type SaleMedia = {
  type: "image";
  /**
   * URL d'ORIGINE de la photo (celle de la source). Elle reste la clé de tout ce qui juge la photo
   * (source retirée, doublons, crédit) ; `mirror` ne sert qu'à l'affichage.
   */
  url: string;
  source?: string | null;
  mirror?: SaleMediaMirror | null;
};

export type SaleScoreFactor = {
  factor_order?: number | null;
  factor_key: string;
  label: string | null;
  reason: string | null;
  delta: number | null;
  weight?: number | null;
  raw_value?: unknown;
  normalized_value?: ScoreFactorExplanation | unknown;
  confidence?: number | null;
  evidence?: string | null;
  evidence_refs?: SaleEvidenceRef[] | unknown;
};

type ScoreFactorExplanation = {
  status?: string | null;
  axis?: string | null;
  axis_label?: string | null;
  question?: string | null;
  decision?: string | null;
  criterion?: string | null;
  reasoning?: string | null;
  calculation?: string | null;
  score_before?: number | null;
  score_after?: number | null;
  confidence_note?: string | null;
  limits?: string | null;
  raw_value_label?: string | null;
  facts?: SaleAnalysisFact[] | unknown;
  proof_level?: string | null;
};

type SaleEvidenceRef = {
  label?: string | null;
  document_label?: string | null;
  document_type?: string | null;
  page_number?: number | null;
  excerpt?: string | null;
  confidence?: number | null;
};

type SaleAnalysisFact = {
  status?: string | null;
  statement?: string | null;
  document_label?: string | null;
  document_type?: string | null;
  page_number?: number | null;
  confidence?: number | null;
};

type SaleRiskOccurrence = {
  document_url: string | null;
  document_label: string | null;
  document_type: string | null;
  page_number: number | null;
  excerpt: string | null;
  confidence: number | null;
  detector?: string | null;
  detector_version?: string | null;
  matched_terms?: unknown;
  score_impact?: number | null;
  updated_at?: string | null;
};

export type SaleRisk = {
  risk_type: string;
  risk_label: string;
  severity: number | null;
  evidence: string | null;
  evidence_json?: RiskEvidenceJson | unknown;
  confidence?: number | null;
  detector?: string | null;
  detector_version?: string | null;
  score_impact?: number | null;
  occurrences?: SaleRiskOccurrence[] | null;
};

type RiskEvidenceJson = SaleEvidenceRef & {
  source_kind?: string | null;
  matched_terms?: unknown;
  occurrence_count?: number | null;
  risk_status?: string | null;
  source_status?: string | null;
  decision_chain?: Array<{ step?: string | null; decision?: string | null }> | unknown;
  verification_priority?: string | null;
  reasoning?: string | null;
  why_it_matters?: string | null;
  next_action?: string | null;
  document_context?: string | null;
  document_weight?: number | null;
  fact?: string | null;
  status?: string | null;
  question?: string | null;
  decision?: string | null;
  confidence_note?: string | null;
};

/** Keys of the listing whose displayed value may come from a reply of the prosecuting lawyer. */
export type LawyerFactKey =
  | "surface_m2"
  | "land_surface_m2"
  | "rooms_count"
  | "occupancy_status"
  | "starting_price_eur"
  | "sale_date"
  | "property_type";

/** Quality of the contacted professional who sent a value: shown on the listing, never their name. */
export type ReplySenderType =
  | "lawyer"
  | "notary"
  | "state_service"
  | "judicial_officer"
  | "sale_organizer";

/**
 * Public projection of one such value (`get_public_sale_reply_fact_sources`): the key, the day the reply
 * was received (`YYYY-MM-DD`, Paris time), how it was published (`manual`: accepted by an administrator;
 * `auto`: without review) and who sent it. Never the value, the message or the fact id.
 */
export type LawyerFactSource = {
  key: LawyerFactKey;
  receivedOn: string;
  mode: "manual" | "auto";
  sender: ReplySenderType;
};

/** Displayed columns that the automatic reading of the pieces may fill (lot V3b-2). */
export type DocumentFactKey = "app_surface_m2" | "land_surface_m2" | "rooms_count";

/**
 * Public projection of one value read automatically in a piece (`get_public_sale_document_fact_sources`):
 * the column, the type of the piece (a code such as `cahier_conditions_vente`, or `null`), its page and the
 * SHA-256 digest (hex) of the address of the piece, given only to an account the views already serve the
 * pieces to (Analyse offer, unlocked sale), `null` otherwise (always on the public page). Never the value,
 * the quote or the address.
 */
export type DocumentFactSource = {
  key: DocumentFactKey;
  documentType: string | null;
  /** Label of that type in the list of pieces (`documentTypeLabel`), set when the row is read. */
  documentLabel: string | null;
  page: number;
  documentKey: string | null;
  /**
   * Valeur transmise par l'avocat poursuivant dans cette pièce (`get_sale_lawyer_fact_pages`) : la pièce telle
   * que la mention la nomme (« le cahier des conditions de vente transmis par l’avocat »), posée à la lecture.
   * Absent pour une valeur relevée automatiquement par la lecture des pièces.
   */
  transmittedPiece?: string;
};

/** Phrases à afficher : « Visite : le 06/10/2026 à 14 h. Source : avocat poursuivant, message du… ». */
export type AcceptedReplyFacts = { visit?: string; energy?: string };

/**
 * Pièce transmise par l'avocat poursuivant, mentionnée sans fichier (`get_sale_lawyer_pieces`) : son type (code
 * de la liste fermée, ou `null`), le jour de réception (`AAAA-MM-JJ`, heure de Paris), son nombre de pages, et la
 * phrase de la mention, posée à la lecture. Jamais le nom du fichier, son contenu ni son adresse.
 */
export type LawyerPiece = {
  documentType: string | null;
  receivedOn: string;
  pageCount: number | null;
  /** « Cahier des conditions de vente transmis par l’avocat poursuivant le 13/11/2026 (48 pages) ». */
  mention: string;
};
