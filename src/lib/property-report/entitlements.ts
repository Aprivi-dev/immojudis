import { ForbiddenError } from "@/lib/api-errors";
import { buildActiveComparablesAnalysis } from "@/lib/active-comparables-analysis";
import { buildNeighborhoodAnalysis } from "@/lib/neighborhood-analysis";
import type { SaleFeatureDoor } from "@/lib/entitlements.server";
import {
  featureAccess,
  featureIncluded,
  isSaleUnlockFeature,
  PLAN_LABELS,
  PLAN_LIMITS,
  type FeatureAccess,
  type FeatureKey,
  type PlanBilling,
  type PlanCode,
  type PlanEntitlements,
} from "@/lib/plans";
import { buildStreetFacadeAnalysis } from "@/lib/street-facade-analysis";
import { buildUrbanPlanningAnalysis } from "@/lib/urban-planning-analysis";
import type { ActiveComparableSales } from "../property-reports";
import { asRecord } from "@/lib/guards";
import { distinctiveSourceNames } from "@/lib/source-names";
import type { AuctionSale, SaleRisk } from "@/lib/types";

/** Ce que dit chaque libellé d'une analyse que l'offre n'ouvre pas. */
export const LOCKED_ANALYSIS_LABEL = "Réservé à l’offre Analyse";

export function buildPlanEntitlements(
  plan: PlanCode,
  currentPeriodEnd: string | null = null,
  limits: PlanEntitlements["limits"] = PLAN_LIMITS[plan],
  billing?: PlanBilling,
  options: {
    launchOffer?: boolean;
    trialEndsAt?: string | null;
    trialEndedAt?: string | null;
    trialExtension?: boolean;
  } = {},
): PlanEntitlements {
  return {
    plan,
    label: PLAN_LABELS[plan],
    hasAnalysisAccess: plan === "analyse",
    currentPeriodEnd,
    ...(billing ? { billing } : {}),
    // Marqueurs d'affichage : le plan est Analyse pendant un essai gratuit (pas parce que le compte
    // est abonné ou premium), ou l'essai est fini.
    ...(options.launchOffer ? { launchOffer: true as const } : {}),
    ...(options.launchOffer && options.trialEndsAt ? { trialEndsAt: options.trialEndsAt } : {}),
    ...(options.launchOffer && options.trialExtension ? { trialExtension: true as const } : {}),
    ...(!options.launchOffer && options.trialEndedAt ? { trialEndedAt: options.trialEndedAt } : {}),
    limits,
    features: planFeatures((feature) => featureAccess(plan, feature)),
  };
}

function planFeatures(
  access: (feature: FeatureKey) => FeatureAccess,
): PlanEntitlements["features"] {
  return {
    salesStatistics: access("sales.statistics"),
    saleFavorites: access("sales.favorites"),
    salesCsvExport: access("sales.csvExport"),
    multiPropertyAnalysis: access("sales.multiPropertyAnalysis"),
    smartAlerts: access("alerts.advanced"),
    realtimeAlertChanges: access("alerts.realtimeChanges"),
    watchedZones: access("alerts.watchedZones"),
    dpeExplorer: access("dpe.latest"),
    marketDemographics: access("market.demographics"),
    marketPriceDistribution: access("market.priceDistribution"),
    valueEstimate: access("property.valueEstimate"),
    cadastralAnalysis: access("property.cadastralAnalysis"),
    nearbyServices: access("property.nearbyServices"),
    savedReports: access("property.savedReports"),
    pdfExport: access("property.pdfExport"),
    urbanPlanning: access("property.urbanPlanning"),
    streetFacade: access("property.streetFacade"),
    saleHistory: access("property.saleHistory"),
    soldComparables: access("property.soldComparables"),
    activeComparables: access("property.activeComparables"),
    neighborhoodAnalysis: access("property.neighborhoodAnalysis"),
    outcomeGraph: access("property.outcomeGraph"),
    bidCeiling: access("property.bidCeiling"),
    advancedBidScenarios: access("property.advancedBidScenarios"),
    dpeMap: access("dpe.map"),
    lawyerDirectory: access("lawyers.directory"),
    lawyerReferrals: access("lawyers.referrals"),
    audienceTracking: access("workspace.audienceTracking"),
    workspaceCollaboration: access("workspace.collaboration"),
  };
}

/**
 * Whether `feature` is open for a sale reached through `door`: the rights of the offer, plus, for the
 * unlock of this sale, those of `SALE_UNLOCK_FEATURES`. The same rule as `doorFor`
 * (`entitlements.server.ts`), once the door is known.
 */
export function featureOpenFor(
  plan: PlanEntitlements,
  door: SaleFeatureDoor,
  feature: FeatureKey,
): boolean {
  return featureIncluded(plan.plan, feature) || (door === "unlock" && isSaleUnlockFeature(feature));
}

/**
 * The rights shown with a sale reached through `door`. For an unlock, the rights it opens read
 * « included », and the report and PDF quotas of Découverte (0 a month, a display value that blocks
 * nothing) are not shown: the daily caps (`enforceDailyOperationLimits`) are the only ones.
 */
export function planForSaleDoor(plan: PlanEntitlements, door: SaleFeatureDoor): PlanEntitlements {
  if (door === "plan") return plan;
  return {
    ...plan,
    limits: {
      ...plan.limits,
      propertyReportsPerMonth: null,
      pdfExportsPerMonth: null,
    },
    features: planFeatures((feature) =>
      isSaleUnlockFeature(feature) ? "included" : featureAccess(plan.plan, feature),
    ),
  };
}

/**
 * What the unlock of a sale never opens, removed from the sale before any response or report: the
 * investment score and its factors, the pipeline's risk notes, the source names and urls, the raw
 * payload. The columns `v_auction_sales_unlocked` empties, applied again on the server side so that a
 * sale read for an unlock carries none of them whatever its origin. The source also travels inside
 * `sale_procedure`, `source_conflicts`, `source_presence`, `source_checks` (`saleWithoutListingSource`)
 * and `risks` (`risksWithoutListingSource`): it is removed there too; the case documents of the unlocked
 * sale keep their url.
 */
export function unlockedSaleProjection(sale: AuctionSale): AuctionSale {
  const {
    raw_payload: _rawPayload,
    premium_readiness_score: _readinessScore,
    premium_readiness_status: _readinessStatus,
    premium_readiness_policy_version: _readinessPolicy,
    premium_readiness_factors: _readinessFactors,
    premium_readiness_blockers: _readinessBlockers,
    premium_readiness_missing_fields: _readinessMissing,
    premium_readiness_evaluated_at: _readinessEvaluatedAt,
    ...rest
  } = saleWithoutListingSource(sale, { documentUrls: true });
  return {
    ...rest,
    investment_score: null,
    investment_summary: null,
    score_version: null,
    score_confidence: null,
    score_factors: [],
    risk_notes: null,
    risks: risksWithoutListingSource(sale.risks),
    source_name: null,
    primary_source: null,
    source_url: null,
    source_urls: [],
    dedupe_confidence: null,
    quality_flags: [],
  };
}

/**
 * Whether the reader may follow the url of the case documents: `true` for a sale the account unlocked
 * (`v_auction_sales_unlocked`), `false` for a sale it did not (`v_auction_sales_discovery`, which also
 * empties `documents` and `documents_rich`).
 */
export type ListingSourceProjection = { documentUrls: boolean };

/**
 * The sale as the views of a reader without the Analyse offer serve it (migrations 20261123100000 and
 * 20261124100000): `sale_procedure` and `source_blocks.sale_procedure` through
 * `saleProcedureWithoutListingSource`, `source_conflicts` through `sourceConflictsWithoutListingSource`,
 * `source_presence` through `sourcePresenceWithoutListingSource`, `source_checks` through
 * `sourceChecksWithoutListingSource`. Nothing else changes; an absent column stays absent.
 */
export function saleWithoutListingSource(
  sale: AuctionSale,
  projection: ListingSourceProjection,
): AuctionSale {
  const {
    sale_procedure: saleProcedure,
    source_blocks: sourceBlocks,
    source_conflicts: sourceConflicts,
    source_presence: sourcePresence,
    source_checks: sourceChecks,
  } = sale;
  return {
    ...sale,
    ...(saleProcedure === undefined
      ? {}
      : {
          sale_procedure: saleProcedureWithoutListingSource(
            saleProcedure,
            projection,
          ) as AuctionSale["sale_procedure"],
        }),
    ...(sourceBlocks && "sale_procedure" in sourceBlocks
      ? {
          source_blocks: {
            ...sourceBlocks,
            sale_procedure: saleProcedureWithoutListingSource(
              sourceBlocks.sale_procedure,
              projection,
            ),
          },
        }
      : {}),
    ...(sourceConflicts === undefined
      ? {}
      : { source_conflicts: sourceConflictsWithoutListingSource(sourceConflicts) }),
    ...(sourcePresence === undefined
      ? {}
      : { source_presence: sourcePresenceWithoutListingSource(sourcePresence) }),
    ...(sourceChecks === undefined
      ? {}
      : { source_checks: sourceChecksWithoutListingSource(sourceChecks) }),
  };
}

/**
 * Kinds of `sale_procedure.verification.case_sources` a reader without the Analyse offer may see, as
 * the pipeline writes them (`_case_sources`, `services/data-pipeline/src/sale_procedure.py`): the case
 * documents and the official reference of the competent court. The `listing` entry carries the source
 * url and name; any other or unknown kind is removed too (closed by default).
 */
const UNLOCK_CASE_SOURCE_KINDS: ReadonlySet<unknown> = new Set(["document", "official_reference"]);

/**
 * `sale_procedure` without the listing source: the case sources outside `UNLOCK_CASE_SOURCE_KINDS`,
 * the listing platform's name on the documents (the pipeline copies `source_name` there), their url
 * unless `documentUrls`, and every `…source_url` key (schedule, payment deadline, facts: the pipeline
 * fills them with the listing url). `case_sources` that is not an array holds no entry of an allowed
 * kind: it becomes empty. The official reference keeps its url.
 * The database applies the same rule to the views of a reader without the Analyse offer
 * (`app_private.sale_procedure_without_listing_source`, migration 20261123100000): the parity test
 * `sale-procedure-without-listing-source.test.ts` passes the same cases to both.
 */
export function saleProcedureWithoutListingSource(
  value: unknown,
  { documentUrls }: ListingSourceProjection,
): unknown {
  const procedure = withoutSourceUrlKeys(value);
  if (!procedure || typeof procedure !== "object" || Array.isArray(procedure)) return procedure;
  const record = procedure as Record<string, unknown>;
  const verification = record.verification;
  if (!verification || typeof verification !== "object" || Array.isArray(verification)) {
    return record;
  }
  if (!("case_sources" in verification)) return record;
  const caseSources = (verification as Record<string, unknown>).case_sources;
  return {
    ...record,
    verification: {
      ...verification,
      case_sources: (Array.isArray(caseSources) ? caseSources : [])
        .filter((source) => UNLOCK_CASE_SOURCE_KINDS.has(asRecord(source).kind))
        .map((source) => {
          const entry = asRecord(source);
          if (entry.kind === "official_reference") return entry;
          const { source_name: _listingSourceName, url, ...document } = entry;
          return documentUrls && "url" in entry ? { ...document, url } : document;
        }),
    },
  };
}

/**
 * `source_conflicts` (`services/data-pipeline/src/dedupe.py`) carries the listing urls
 * (`selected_source`, `alternative_source`, `observed_primary_source`). Without the Analyse offer the
 * application reads a conflict's `field` only (`fact-reliability.ts`, `sale-procedure.ts`,
 * `ai-review-display.ts`) and whether there is a conflict (`listing-completeness.ts`): each conflict keeps
 * `field` (a string), nothing else. Same rule as `app_private.source_conflicts_without_listing_source`.
 */
export function sourceConflictsWithoutListingSource(
  value: unknown,
): NonNullable<AuctionSale["source_conflicts"]> {
  if (!Array.isArray(value)) return [];
  return value.map((conflict) => {
    const field = asRecord(conflict).field;
    return typeof field === "string" ? { field } : {};
  });
}

/** The keys of a `source_presence` entry the application reads (`listing-completeness.ts`). */
const SOURCE_PRESENCE_KEYS = ["availability", "state"] as const;

/**
 * `source_presence` is keyed by the names of the source platforms, and its entries copy unfiltered the
 * keys inherited from `raw_payload.source_presence` (`extras`). Without the Analyse offer: entries
 * re-keyed `source_1`, `source_2`... in the order of the names (code points, as the C collation of
 * `app_private.source_presence_without_listing_source`), with `availability` and `state` only.
 */
export function sourcePresenceWithoutListingSource(
  value: unknown,
): NonNullable<AuctionSale["source_presence"]> {
  const presence = asRecord(value);
  return Object.fromEntries(
    Object.keys(presence)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
      .map((name, index) => {
        const entry = asRecord(presence[name]);
        return [
          `source_${index + 1}`,
          Object.fromEntries(
            SOURCE_PRESENCE_KEYS.filter((key) => key in entry).map((key) => [key, entry[key]]),
          ),
        ];
      }),
  );
}

/**
 * The keys of a `source_checks` entry the application reads: `checked_at`, `field` and `fields`
 * (`fact-reliability.ts`), `checked_at` and `extractor_version` (`listing-completeness.ts`).
 */
const SOURCE_CHECK_KEYS = ["checked_at", "extractor_version", "field", "fields"] as const;

/**
 * `source_checks` (`services/data-pipeline/src/freshness.py`) is keyed by the listing urls, and each
 * check carries `source_name`, the name of the source platform, with fingerprints and the state of the
 * capture. Without the Analyse offer: entries re-keyed `source_1`, `source_2`... in the order of the
 * keys (code points, as the C collation of `app_private.source_checks_without_listing_source`,
 * migration 20261124100000), with `SOURCE_CHECK_KEYS` only.
 */
export function sourceChecksWithoutListingSource(
  value: unknown,
): NonNullable<AuctionSale["source_checks"]> {
  const checks = asRecord(value);
  return Object.fromEntries(
    Object.keys(checks)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
      .map((url, index) => {
        const entry = asRecord(checks[url]);
        return [
          `source_${index + 1}`,
          Object.fromEntries(
            SOURCE_CHECK_KEYS.filter((key) => key in entry).map((key) => [key, entry[key]]),
          ),
        ];
      }),
  );
}

/**
 * `document_type` of a piece of the case file, as the pipeline writes them (`pdf_document_types.py`),
 * with the older names `knownDocumentTypeLabel` still reads. `source_listing` is the listing itself; any
 * other or unknown type is not a piece (closed by default).
 */
export const PIECE_DOCUMENT_TYPES: ReadonlySet<unknown> = new Set([
  "annonce_vente",
  "bail",
  "cadastre",
  "cahier_conditions",
  "cahier_conditions_vente",
  "conditions_vente",
  "copropriete",
  "diagnostics",
  "diagnostics_techniques",
  "document",
  "other",
  "pdf",
  "procedure_saisie",
  "proces_verbal",
  "pv_descriptif",
  "pv_huissier",
  "pv_notaire",
  "titre_propriete",
  "urbanisme",
]);

/** The keys of a risk's proof (`evidence_json` or an occurrence) the application reads. */
export const RISK_PROOF_KEYS = [
  "confidence",
  "confidence_note",
  "decision",
  "document_context",
  "document_label",
  "document_type",
  "document_url",
  "excerpt",
  "fact",
  "matched_terms",
  "next_action",
  "page_number",
  "question",
  "reasoning",
  "risk_status",
  "source_kind",
  "source_status",
  "status",
  "updated_at",
  "verification_priority",
  "why_it_matters",
] as const;

/**
 * `risks` without the listing source, for an unlocked sale: a proof keeps `RISK_PROOF_KEYS` only, and its
 * url and label only when it comes from a piece of the case file. Any other proof (a risk read in the
 * listing's text) keeps its texts through `textWithoutListingSource`. `score_impact` goes with the score.
 * The database applies the same rule to `v_auction_sales_unlocked`
 * (`app_private.risks_without_listing_source`, migration 20270105001700): the parity test
 * `risks-without-listing-source.test.ts` passes the same cases to both.
 */
export function risksWithoutListingSource(value: unknown): SaleRisk[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((risk) => risk && typeof risk === "object" && !Array.isArray(risk))
    .map((risk) => ({
      risk_type: risk.risk_type ?? null,
      risk_label: risk.risk_label ?? null,
      severity: risk.severity ?? null,
      confidence: risk.confidence ?? null,
      // The finding is the excerpt of the retained proof: same rule.
      evidence: riskProofWithoutListingSource({
        document_type: asRecord(risk.evidence_json).document_type,
        excerpt: risk.evidence ?? null,
      }).excerpt as string | null,
      evidence_json: riskProofWithoutListingSource(risk.evidence_json),
      occurrences: (Array.isArray(risk.occurrences) ? risk.occurrences : []).map(
        riskProofWithoutListingSource,
      ) as SaleRisk["occurrences"],
    }));
}

function riskProofWithoutListingSource(value: unknown): Record<string, unknown> {
  const proof = asRecord(value);
  const kept = Object.fromEntries(
    RISK_PROOF_KEYS.filter((key) => key in proof).map((key) => [key, proof[key]]),
  );
  if (PIECE_DOCUMENT_TYPES.has(kept.document_type)) return kept;
  const { document_url: _url, document_label: _label, ...text } = kept;
  return Object.fromEntries(
    Object.entries(text).map(([key, item]) => [
      key,
      Array.isArray(item) ? item.map(leafWithoutListingSource) : leafWithoutListingSource(item),
    ]),
  );
}

function leafWithoutListingSource(value: unknown): unknown {
  if (typeof value === "string") return textWithoutListingSource(value);
  // No proof key holds an object or a nested list.
  return value && typeof value === "object" ? null : value;
}

const WORD = "a-z0-9\\u00c0-\\u00ff";
/** « Source : » goes with what it introduces. */
const SOURCE_PREFIX = `(?:(?<![${WORD}])sources?[ \\u00a0]*:[ \\u00a0]*)?`;
const URL_REST = `[${WORD}/?#&=%._~:+,;@!$*-]*[${WORD}/]`;

/**
 * What names the listing source in a text, as regular expressions both PostgreSQL and JavaScript read the
 * same way (`app_private.text_without_listing_source` holds the same strings): web addresses, with or
 * without a scheme (the listing sites are all in .fr or .com; an amount, a date, « art. L.322-5 » or
 * « M.Dupont » is none), then the names that are not also common words.
 */
export const LISTING_SOURCE_PATTERNS = [
  `${SOURCE_PREFIX}(?:(?:https?://|www\\.)${URL_REST}|(?:[a-z0-9][a-z0-9@_-]*\\.)+(?:fr|com)(?![${WORD}@_-])(?:/(?:${URL_REST})?|[?#]${URL_REST})?)`,
  `${SOURCE_PREFIX}(?<![${WORD}])(?:${distinctiveSourceNames()
    .map((name) => name.replaceAll(".", "\\.").replaceAll("è", "[eèÈ]"))
    .join("|")})(?![${WORD}])`,
] as const;

export function textWithoutListingSource(text: string): string {
  // A space in place of each match: what surrounds it never joins into a new address.
  return LISTING_SOURCE_PATTERNS.reduce(
    (rest, pattern) => rest.replace(new RegExp(pattern, "gi"), " "),
    text,
  ).replace(/ {2,}/g, " ");
}

function withoutSourceUrlKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSourceUrlKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !key.endsWith("source_url"))
      .map(([key, item]) => [key, withoutSourceUrlKeys(item)]),
  );
}

/**
 * Urban planning signals an unlock may show, by `source_kind` as the pipeline writes them
 * (`_collect_text_candidates`, `services/data-pipeline/src/urban_planning.py`): the case pieces
 * (`document`, `pdf`) and the listing's title and description (`sale_text` from « Titre annonce » or
 * « Description annonce »), all already served with the sale. Removed: `source_payload` (leaves of the
 * raw payload and other sources' observations), the raw text of the source (`sale_text` « Texte
 * source »), and any other or unknown kind (closed by default).
 */
const UNLOCK_SIGNAL_SOURCE_KINDS: ReadonlySet<unknown> = new Set(["document", "pdf"]);
const UNLOCK_SALE_TEXT_SOURCES: ReadonlySet<unknown> = new Set([
  "Titre annonce",
  "Description annonce",
]);

export function urbanPlanningSignalsForDoor<
  Signal extends { sourceKind?: string | null; sourceName?: string | null },
>(signals: Signal[], door: SaleFeatureDoor): Signal[] {
  if (door === "plan") return signals;
  return signals.filter(
    (signal) =>
      UNLOCK_SIGNAL_SOURCE_KINDS.has(signal.sourceKind) ||
      (signal.sourceKind === "sale_text" && UNLOCK_SALE_TEXT_SOURCES.has(signal.sourceName)),
  );
}

export function assertEntitlementIncluded(
  plan: PlanEntitlements,
  feature: FeatureKey,
  message: string,
) {
  if (!featureIncluded(plan.plan, feature)) throw new ForbiddenError(message);
}

export function emptyActiveComparableSales(): ActiveComparableSales {
  return {
    scopeLabel: LOCKED_ANALYSIS_LABEL,
    sales: [],
  };
}

/**
 * Locks the sections of a saved snapshot that `plan`, through `door`, does not open. An unlock opens
 * every section of its sale's report (`SALE_UNLOCK_FEATURES`).
 */
export function sanitizeReportSnapshotForPlan(
  snapshot: Record<string, unknown>,
  plan: PlanEntitlements,
  door: SaleFeatureDoor,
): Record<string, unknown> {
  const open = (feature: FeatureKey) => featureOpenFor(plan, door, feature);
  const analysis = asRecord(snapshot.analysis);
  const sanitizedAnalysis: Record<string, unknown> = {
    ...analysis,
    marketComparablesAnalysis: gateMarketComparablesAnalysis(
      asRecord(analysis.marketComparablesAnalysis),
      plan,
      door,
    ),
  };

  if (!open("property.soldComparables")) {
    sanitizedAnalysis.valuationBacktest = null;
  }
  if (!open("property.urbanPlanning")) {
    sanitizedAnalysis.urbanPlanningAnalysis = lockedUrbanPlanningAnalysis();
  }
  if (!open("property.streetFacade")) {
    sanitizedAnalysis.streetFacadeAnalysis = lockedStreetFacadeAnalysis();
  }
  if (!open("property.neighborhoodAnalysis")) {
    sanitizedAnalysis.neighborhoodAnalysis = lockedNeighborhoodAnalysis();
  }
  if (!open("property.activeComparables")) {
    sanitizedAnalysis.activeComparablesAnalysis = lockedActiveComparablesAnalysis();
  }

  return {
    ...snapshot,
    analysis: sanitizedAnalysis,
    gatedFeatures: planForSaleDoor(plan, door).features,
  };
}

export function gateMarketComparablesAnalysis<T extends object>(
  analysis: T,
  plan: PlanEntitlements,
  door: SaleFeatureDoor,
): T {
  return {
    ...analysis,
    ...(!featureOpenFor(plan, door, "property.soldComparables") ? { retainedComparables: [] } : {}),
    ...(!featureOpenFor(plan, door, "property.saleHistory") ? { addressHistory: [] } : {}),
  } as T;
}

export function lockedUrbanPlanningAnalysis(): ReturnType<typeof buildUrbanPlanningAnalysis> {
  return {
    available: false,
    status: "missing",
    confidence: "low",
    confidenceLabel: LOCKED_ANALYSIS_LABEL,
    items: [],
    missingChecks: [],
    summary: "Fonctionnalité réservée à l’offre Analyse.",
    decisionImpact: "Débloquez l'analyse pour intégrer urbanisme, permis et servitudes.",
    nextActions: [],
    limitations: [],
  };
}

export function lockedStreetFacadeAnalysis(): ReturnType<typeof buildStreetFacadeAnalysis> {
  return {
    available: false,
    status: "missing",
    label: LOCKED_ANALYSIS_LABEL,
    locationQuality: "missing",
    confidence: "low",
    confidenceLabel: LOCKED_ANALYSIS_LABEL,
    addressLabel: null,
    coordinates: null,
    mapUrl: null,
    streetLevelUrl: null,
    aerial3dUrl: null,
    summary: "Fonctionnalité réservée à l’offre Analyse.",
    decisionImpact: "Débloquez l'analyse pour contrôler façade, rue et vues externes.",
    nextActions: [],
    limitations: [],
  };
}

export function lockedNeighborhoodAnalysis(): ReturnType<typeof buildNeighborhoodAnalysis> {
  return {
    available: false,
    status: "missing",
    label: LOCKED_ANALYSIS_LABEL,
    confidence: "low",
    confidenceLabel: LOCKED_ANALYSIS_LABEL,
    dimensions: [],
    marketPositionLabel: LOCKED_ANALYSIS_LABEL,
    serviceCoverageLabel: LOCKED_ANALYSIS_LABEL,
    locationQualityLabel: LOCKED_ANALYSIS_LABEL,
    signals: [],
    summary: "Fonctionnalité réservée à l’offre Analyse.",
    decisionImpact: "Débloquez l'analyse pour croiser marché, services, rue et signaux source.",
    nextActions: [],
    limitations: [],
  };
}

export function lockedActiveComparablesAnalysis(): ReturnType<
  typeof buildActiveComparablesAnalysis
> {
  return {
    available: false,
    status: "missing",
    confidence: "low",
    confidenceLabel: LOCKED_ANALYSIS_LABEL,
    scopeLabel: LOCKED_ANALYSIS_LABEL,
    items: [],
    summary: "Fonctionnalité réservée à l’offre Analyse.",
    decisionImpact: "Débloquez l'analyse pour comparer les biens encore en vente.",
    nextActions: [],
    limitations: [],
  };
}
