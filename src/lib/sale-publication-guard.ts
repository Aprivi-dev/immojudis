import "server-only";
import { z } from "zod";
import { NotFoundError } from "@/lib/api-errors";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

/**
 * A sale marked with one of the quarantine keys must never be used by a
 * user-facing server path that reads with the service role.  The service role
 * bypasses RLS, so those paths cannot rely on the authenticated table policy
 * or on a security-invoker view to hide the row.
 *
 * The keys are the same three as `_QUARANTINE_PAYLOAD_KEYS` (pipeline,
 * src/admission.py) and `app_private.catalogue_quarantine_from_payload`
 * (migration 20261028110200): a test keeps the three lists equal.
 */
export const PUBLICATION_QUARANTINE_PAYLOAD_KEYS = [
  "publication_quarantine",
  "publication_identity_conflict",
  "source_identity_mismatch",
] as const;

/**
 * Columns to select so that a service-role query can apply the guard: the
 * `catalogue_quarantined` projection plus one text marker per key (the markers
 * cover a database where the projection was not recomputed yet).
 */
export const PUBLICATION_QUARANTINE_SELECT =
  "status,catalogue_quarantined,publication_quarantine:raw_payload->>publication_quarantine,publication_identity_conflict:raw_payload->>publication_identity_conflict,source_identity_mismatch:raw_payload->>source_identity_mismatch" as const;
/**
 * Columns to read many sales without the heavy `raw_payload`. Enough on their own only for aggregate
 * figures (counts, medians, hearing dates or towns of a court), with no sale, address or person's name.
 * A sale that is shown, or a list of sales to show, must be read again with
 * `PUBLICATION_QUARANTINE_SELECT`.
 */
export const PUBLICATION_QUARANTINE_FIRST_PASS_SELECT = "status,catalogue_quarantined" as const;

/** The columns of `PUBLICATION_QUARANTINE_SELECT`, for a caller that validates its rows with a zod object. */
export const publicationQuarantineShape = {
  status: z.string().nullable().optional(),
  catalogue_quarantined: z.boolean().nullable().optional(),
  publication_quarantine: z.string().nullable().optional(),
  publication_identity_conflict: z.string().nullable().optional(),
  source_identity_mismatch: z.string().nullable().optional(),
};

export const SALE_PUBLICATION_UNAVAILABLE_MESSAGE = "Vente introuvable ou inaccessible.";
const PUBLICATION_LOOKUP_BATCH_SIZE = 100;

export class SalePublicationUnavailableError extends NotFoundError {
  constructor(message = SALE_PUBLICATION_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = "SalePublicationUnavailableError";
  }
}

export function isPublicationQuarantined(rawPayload: unknown, status?: unknown): boolean {
  const payload =
    rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
      ? (rawPayload as Record<string, unknown>)
      : {};
  return (
    isPublicationQuarantinedMarker(null, status) ||
    PUBLICATION_QUARANTINE_PAYLOAD_KEYS.some((key) => isPublicationQuarantinedMarker(payload[key]))
  );
}

/**
 * Row read with `PUBLICATION_QUARANTINE_SELECT`: hidden when the projection says so, when the
 * status is `quarantined` or when any of the three keys carries a marker.
 */
export function isPublicationQuarantinedGuardRow(row: {
  status?: unknown;
  catalogue_quarantined?: unknown;
  publication_quarantine?: unknown;
  publication_identity_conflict?: unknown;
  source_identity_mismatch?: unknown;
}): boolean {
  return (
    row.catalogue_quarantined === true ||
    isPublicationQuarantinedMarker(null, row.status) ||
    PUBLICATION_QUARANTINE_PAYLOAD_KEYS.some((key) => isPublicationQuarantinedMarker(row[key]))
  );
}

export function isPublicationQuarantinedMarker(marker: unknown, status?: unknown): boolean {
  if (typeof status === "string" && status.trim().toLocaleLowerCase("fr-FR") === "quarantined") {
    return true;
  }
  if (marker === undefined || marker === null) return false;
  return String(marker).trim().length > 0;
}

/**
 * Vente annulée ou retirée : sa fiche est fermée, comme celle d'une vente introuvable. Ce qui ne s'affiche qu'avec la
 * fiche (`sale-location.server.ts`, `featured-lawyers.ts`, `lawyer-directory.ts`) se ferme donc à tout retrait, alors
 * que ce que le compte garde après elle (rapports, comparaisons, statistiques de l'offre) reste ouvert quand le retrait
 * est expliqué (`assertWithdrawalExplained`, `readAnswerableSaleIds`).
 */
export function isWithdrawnStatus(status: unknown): boolean {
  return status === "cancelled" || status === "withdrawn";
}

export function assertPublicationVisiblePayload(rawPayload: unknown): void {
  if (isPublicationQuarantined(rawPayload)) {
    throw new SalePublicationUnavailableError();
  }
}

export function assertPublicationVisibleSaleRow(
  row: { id?: unknown; raw_payload?: unknown; status?: unknown } | null | undefined,
): asserts row is { id: string; raw_payload?: unknown; status?: unknown } {
  if (!row || typeof row.id !== "string" || row.id.length === 0) {
    throw new SalePublicationUnavailableError();
  }
  if (isPublicationQuarantined(row.raw_payload, row.status)) {
    throw new SalePublicationUnavailableError();
  }
}

/**
 * Explicitly checks a sale before a user-facing service-role read.  Database
 * errors are allowed to propagate so an unavailable guard fails closed.
 */
export async function assertSalePublicationVisible(saleId: string): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("auction_sales")
    .select(`id,${PUBLICATION_QUARANTINE_SELECT}` as const)
    .eq("id", saleId)
    .maybeSingle();

  if (error) throw error;
  if (!data || typeof data.id !== "string" || isPublicationQuarantinedGuardRow(data)) {
    throw new SalePublicationUnavailableError();
  }
}

/**
 * Filters rows returned through a service-role query while retaining the
 * caller's row type.  Query errors must be handled by the caller before this
 * function is reached; an absent row is therefore simply not visible.
 */
export function publicationVisibleRows<T extends { raw_payload?: unknown; status?: unknown }>(
  rows: readonly T[],
): T[] {
  return rows.filter((row) => !isPublicationQuarantined(row.raw_payload, row.status));
}

export async function getPublicationVisibleSaleIds(
  saleIds: readonly string[],
): Promise<Set<string>> {
  const uniqueSaleIds = [...new Set(saleIds)];
  if (!uniqueSaleIds.length) return new Set();

  const visibleSaleIds = new Set<string>();
  // Exports can inspect 1,000 sales. Keep each PostgREST query URL bounded;
  // propagate any batch error before returning a partial visible set.
  for (let start = 0; start < uniqueSaleIds.length; start += PUBLICATION_LOOKUP_BATCH_SIZE) {
    const { data, error } = await supabaseAdmin
      .from("auction_sales")
      .select(`id,${PUBLICATION_QUARANTINE_SELECT}` as const)
      .in("id", uniqueSaleIds.slice(start, start + PUBLICATION_LOOKUP_BATCH_SIZE));

    if (error) throw error;
    for (const sale of data ?? []) {
      if (typeof sale.id === "string" && !isPublicationQuarantinedGuardRow(sale)) {
        visibleSaleIds.add(sale.id);
      }
    }
  }
  return visibleSaleIds;
}
