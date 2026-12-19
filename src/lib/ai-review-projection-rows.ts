import {
  AI_REVIEW_FIELD_KEYS,
  type AiReviewCitationStatus,
  type AiReviewProjectionReadModel,
  type AiReviewState,
} from "@/lib/ai-review-guard";
import { isCalendarDay } from "@/lib/calendar-day";
import { LISTING_DPE_CLASS_KEYS } from "@/lib/dpe";
import { parisDateKeyOrNull } from "@/lib/paris-time";

/**
 * Relecture IA d'une vente : les colonnes lues, l'assainissement des lignes de projection, les lignes
 * de couverture manquante et la dérive de la valeur canonique. La lecture elle-même, commune à la
 * route `/api/sales/ai-review` et au calcul des pépites, est `readAiReviewProjections`
 * (`ai-review-projections.server.ts`) ; ce module ne lit aucune donnée.
 */

export const PROJECTION_COLUMNS =
  "auction_sale_id,field_key,review_state,citation_status,is_publishable,source_name,source_url";
export const CASE_STATUS_COLUMNS = "auction_sale_id,mapping_status,access_state";
export const PUBLISHABLE_COLUMNS =
  "auction_sale_id,field_key,review_state,citation_status,is_publishable,source_name,source_url,value_jsonb";
export const CANONICAL_COLUMNS =
  "id,property_type,city,sale_date,starting_price_eur,habitable_surface_m2,carrez_surface_m2,land_surface_m2,occupancy_status,rooms_count,parking_count,source_blocks,source_blocks_by_source";
const projectionFieldKeys = new Set<string>(AI_REVIEW_FIELD_KEYS);
const reviewStates = new Set<AiReviewState>([
  "resolved",
  "unknown",
  "absent",
  "unresolved",
  "unverified",
]);
const citationStatuses = new Set<AiReviewCitationStatus>([
  "verified",
  "unverified",
  "not_required",
]);

export function sanitizeProjectionRows(
  rows: unknown[] | null,
  visibleSaleIds: ReadonlySet<string>,
  canonicalMismatches: ReadonlySet<string> = new Set(),
): AiReviewProjectionReadModel[] {
  return (rows ?? []).flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];
    const row = candidate as Record<string, unknown>;
    const auctionSaleId = row.auction_sale_id;
    const fieldKey = row.field_key;
    const reviewState = row.review_state;
    const citationStatus = row.citation_status;
    const isPublishable = row.is_publishable;
    if (
      typeof auctionSaleId !== "string" ||
      !visibleSaleIds.has(auctionSaleId) ||
      typeof fieldKey !== "string" ||
      !projectionFieldKeys.has(fieldKey) ||
      typeof reviewState !== "string" ||
      !reviewStates.has(reviewState as AiReviewState) ||
      typeof citationStatus !== "string" ||
      !citationStatuses.has(citationStatus as AiReviewCitationStatus) ||
      typeof isPublishable !== "boolean"
    ) {
      return [];
    }

    const sourceName = row.source_name;
    const sourceUrl = row.source_url;
    const canonicalMismatch = canonicalMismatches.has(`${auctionSaleId}:${fieldKey}`);
    return [
      {
        auction_sale_id: auctionSaleId,
        field_key: fieldKey,
        review_state: reviewState as AiReviewState,
        citation_status: citationStatus as AiReviewCitationStatus,
        is_publishable: isPublishable && !canonicalMismatch,
        ...(canonicalMismatch ? { canonical_value_matches: false } : {}),
        source_name: typeof sourceName === "string" ? sourceName : null,
        source_url: typeof sourceUrl === "string" ? sourceUrl : null,
      },
    ];
  });
}

export function missingProjectionRows(
  scopedSaleIds: ReadonlySet<string>,
  projections: readonly AiReviewProjectionReadModel[],
): AiReviewProjectionReadModel[] {
  const coveredFields = new Set(
    projections
      .filter(
        (projection): projection is AiReviewProjectionReadModel =>
          typeof projection.auction_sale_id === "string",
      )
      .map((projection) => `${projection.auction_sale_id}:${projection.field_key}`),
  );
  return [...scopedSaleIds].flatMap((id) =>
    AI_REVIEW_FIELD_KEYS.filter((fieldKey) => !coveredFields.has(`${id}:${fieldKey}`)).map(
      (fieldKey) => ({
        auction_sale_id: id,
        field_key: fieldKey,
        review_state: "unresolved" as const,
        citation_status: "not_required" as const,
        is_publishable: false,
        projection_missing: true,
        source_name: null,
        source_url: null,
      }),
    ),
  );
}

/**
 * Only an exact source mapping belongs to the frozen AI review sample. The
 * catalogue contains many ordinary sales with no review projection; those
 * rows must remain explicitly not_reviewed instead of being masked by a
 * synthetic missing-projection block.
 */
export function sampledSaleIds(
  rows: unknown[] | null,
  visibleSaleIds: ReadonlySet<string>,
): Set<string> {
  return new Set(
    (rows ?? []).flatMap((candidate) => {
      if (!candidate || typeof candidate !== "object") return [];
      const row = candidate as AiReviewCaseStatusRow;
      return row.mapping_status === "exact" &&
        typeof row.auction_sale_id === "string" &&
        visibleSaleIds.has(row.auction_sale_id)
        ? [row.auction_sale_id]
        : [];
    }),
  );
}

export type CanonicalSaleRow = {
  id?: unknown;
  property_type?: unknown;
  city?: unknown;
  sale_date?: unknown;
  starting_price_eur?: unknown;
  habitable_surface_m2?: unknown;
  carrez_surface_m2?: unknown;
  land_surface_m2?: unknown;
  occupancy_status?: unknown;
  rooms_count?: unknown;
  parking_count?: unknown;
  source_blocks?: unknown;
  source_blocks_by_source?: unknown;
};

type PrivatePublishableRow = CanonicalSaleRow & {
  auction_sale_id?: unknown;
  field_key?: unknown;
  review_state?: unknown;
  citation_status?: unknown;
  is_publishable?: unknown;
  value_jsonb?: unknown;
};

type AiReviewCaseStatusRow = {
  auction_sale_id?: unknown;
  mapping_status?: unknown;
  access_state?: unknown;
};

export function canonicalMismatchKeys(
  projections: AiReviewProjectionReadModel[],
  publishableRows: unknown[] | null,
  canonicalRows: readonly CanonicalSaleRow[],
): Set<string> {
  const canonicalBySaleId = new Map<string, CanonicalSaleRow>();
  for (const row of canonicalRows) {
    if (typeof row.id === "string") canonicalBySaleId.set(row.id, row);
  }

  const matched = new Set<string>();
  const mismatches = new Set<string>();
  for (const candidate of publishableRows ?? []) {
    if (!candidate || typeof candidate !== "object") continue;
    const row = candidate as PrivatePublishableRow;
    if (
      typeof row.auction_sale_id !== "string" ||
      typeof row.field_key !== "string" ||
      row.is_publishable !== true
    ) {
      continue;
    }
    const key = `${row.auction_sale_id}:${row.field_key}`;
    const canonical = canonicalBySaleId.get(row.auction_sale_id);
    if (
      canonical &&
      isCanonicalValueMatch(
        row.field_key as AiReviewProjectionReadModel["field_key"],
        row.value_jsonb,
        canonical,
      )
    ) {
      matched.add(key);
    } else {
      mismatches.add(key);
    }
  }

  // A publishable metadata row without a corresponding value row is a server
  // drift. Mark it blocked instead of allowing the browser to fall back to the
  // raw auction_sales value.
  for (const projection of projections) {
    if (!projection.is_publishable || !projection.auction_sale_id) continue;
    const key = `${projection.auction_sale_id}:${projection.field_key}`;
    if (!matched.has(key)) mismatches.add(key);
  }
  return mismatches;
}

function isCanonicalValueMatch(
  fieldKey: AiReviewProjectionReadModel["field_key"],
  reviewedValue: unknown,
  sale: CanonicalSaleRow,
): boolean {
  const canonicalValue = canonicalValueForField(fieldKey, sale);
  if (canonicalValue == null || reviewedValue == null) return false;
  if (fieldKey === "sale.sale_date") {
    const reviewedDay = parisSaleDay(reviewedValue);
    return reviewedDay !== null && reviewedDay === parisSaleDay(canonicalValue);
  }
  if (
    [
      "sale.starting_price_eur",
      "property.habitable_surface_m2",
      "property.carrez_surface_m2",
      "property.land_surface_m2",
      "property.rooms_count",
      "property.parking_count",
    ].includes(fieldKey)
  ) {
    const reviewedNumber = numericValue(reviewedValue);
    const canonicalNumber = numericValue(canonicalValue);
    return (
      reviewedNumber !== null && canonicalNumber !== null && reviewedNumber === canonicalNumber
    );
  }
  if (fieldKey === "property.source_energy_dpe_class") {
    const reviewedClass = energyClass(reviewedValue, "dpe");
    return reviewedClass !== null && reviewedClass === energyClass(canonicalValue, "dpe");
  }
  if (fieldKey === "property.source_energy_ges_class") {
    const reviewedClass = energyClass(reviewedValue, "ges");
    return reviewedClass !== null && reviewedClass === energyClass(canonicalValue, "ges");
  }
  const reviewedText = normalizedText(reviewedValue);
  return reviewedText !== null && reviewedText === normalizedText(canonicalValue);
}

function canonicalValueForField(fieldKey: string, sale: CanonicalSaleRow): unknown {
  switch (fieldKey) {
    case "property.property_type":
      return sale.property_type;
    case "property.city":
      return sale.city;
    case "sale.sale_date":
      return sale.sale_date;
    case "sale.starting_price_eur":
      return sale.starting_price_eur;
    case "property.habitable_surface_m2":
      return sale.habitable_surface_m2;
    case "property.carrez_surface_m2":
      return sale.carrez_surface_m2;
    case "property.land_surface_m2":
      return sale.land_surface_m2;
    case "property.occupancy_status":
      return sale.occupancy_status;
    case "property.rooms_count":
      return sale.rooms_count;
    case "property.parking_count":
      return sale.parking_count;
    case "property.source_energy_dpe_class":
      return energyValue(sale, "dpe");
    case "property.source_energy_ges_class":
      return energyValue(sale, "ges");
    default:
      return null;
  }
}

/**
 * Clés lues pour la classe énergie de la vente : celles de la garde SQL de la relecture IA
 * (`app_private.ai_review_compare_field`, migration 20260929103000), qui bloque la projection sur ces
 * mêmes clés. Pour le DPE, les clés de l'annonce lues par le site (`LISTING_DPE_CLASS_KEYS`), dans leur
 * ordre, puis les deux clés propres à la relecture.
 */
const ENERGY_VALUE_KEYS = {
  dpe: [...LISTING_DPE_CLASS_KEYS, "energy_dpe_class", "source_energy_dpe_class"],
  ges: [
    "ges_classe",
    "ges_class",
    "ges",
    "diagnostic_ges",
    "classe_ges",
    "energy_ges_class",
    "source_energy_ges_class",
  ],
} as const satisfies Record<"dpe" | "ges", readonly string[]>;

function energyValue(sale: CanonicalSaleRow, kind: "dpe" | "ges"): unknown {
  return findNestedKeyValue(
    [sale.source_blocks, sale.source_blocks_by_source],
    ENERGY_VALUE_KEYS[kind],
  );
}

function findNestedKeyValue(values: unknown[], keys: readonly string[]): unknown {
  for (const value of values) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    for (const key of keys) {
      if (record[key] != null) return record[key];
    }
    const nested = findNestedKeyValue(Object.values(record), keys);
    if (nested != null) return nested;
  }
  return null;
}

function energyClass(value: unknown, kind: "dpe" | "ges"): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = String(value)
    .trim()
    .toUpperCase()
    .match(new RegExp(`^(?:${kind.toUpperCase()}\\s*[:=-]?\\s*)?([A-G])$`));
  return match?.[1] ?? null;
}

function normalizedText(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim().replace(/\s+/g, " ").toLocaleLowerCase("fr-FR");
  return text || null;
}

function numericValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

const INSTANT_WITH_OFFSET =
  /^(\d{4}-\d{2}-\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;

/**
 * Le jour de Paris, comme la garde SQL (`sale_date at time zone 'Europe/Paris'`, migration
 * 20260929103000) : une date seule « AAAA-MM-JJ » telle quelle, un instant ramené au jour de Paris.
 * Un instant sans décalage serait lu dans le fuseau du serveur : il ne correspond à rien, comme une
 * valeur illisible.
 */
function parisSaleDay(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (isCalendarDay(text)) return text;
  const instant = INSTANT_WITH_OFFSET.exec(text);
  return instant && isCalendarDay(instant[1]) ? parisDateKeyOrNull(text) : null;
}
