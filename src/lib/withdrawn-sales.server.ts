import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { aiReviewProjectionsBySaleId } from "@/lib/ai-review-guard";
import { readAiReviewProjections } from "@/lib/ai-review-projections.server";
import { chunks } from "@/lib/chunks";
import { excludedSaleIds } from "@/lib/document-reading-exclusions.server";
import { saleHeading } from "@/lib/sale-heading";
import {
  isPublicationQuarantinedGuardRow,
  PUBLICATION_QUARANTINE_SELECT,
} from "@/lib/sale-publication-guard";
import { saleTimeZone } from "@/lib/sale-timezone";
import { saleForSearchReview } from "@/lib/search/reviewed-sale";
import type { AuctionSale } from "@/lib/types";
import type { WithdrawnSale } from "@/lib/withdrawn-sales";

/**
 * Ce qui est arrivé à la vente, quand la collecte l'a écrit : l'absence de l'annonce à sa source
 * (`raw_payload.source_absence`), ou le statut lu dans l'annonce (`raw_payload.status`), le même que
 * celui de la vente. `null` sinon : un statut posé autrement ne dit pas pourquoi la vente est retirée.
 */
function publishedOutcome(row: {
  status: string | null;
  listing_status: string | null;
  source_absence: unknown;
}): WithdrawnSale["outcome"] | null {
  const { status, listing_status, source_absence } = row;
  if (status !== "cancelled" && status !== "withdrawn") return null;
  if (status === "withdrawn" && source_absence && typeof source_absence === "object") {
    return "source_absence";
  }
  return listing_status === status ? status : null;
}

/**
 * Parmi ces ventes, celles dont on peut dire le nom et ce qui s'est passé (`WithdrawnSale`). Lecture avec
 * le rôle de service, à n'appeler que pour des ventes que le compte suit. Une vente en quarantaine, ou
 * inscrite dans `document_reading_exclusions` quel qu'en soit le motif, n'est jamais rendue : l'écran garde
 * alors « Annonce retirée du catalogue », sans nom ni motif.
 */
export async function readWithdrawnSales(
  saleIds: readonly string[],
): Promise<Map<string, WithdrawnSale>> {
  const withdrawn = new Map<string, WithdrawnSale>();
  for (const ids of chunks(saleIds)) {
    const { data, error } = await supabaseAdmin
      .from("auction_sales")
      .select(
        `id,source_url,source_urls,property_type,city,sale_date,sale_procedure,starting_price_eur,app_surface_m2,habitable_surface_m2,carrez_surface_m2,land_surface_m2,occupancy_status,rooms_count,parking_count,listing_status:raw_payload->>status,source_absence:raw_payload->source_absence,${PUBLICATION_QUARANTINE_SELECT}` as const,
      )
      .in("id", ids)
      .in("status", ["cancelled", "withdrawn"]);
    if (error) throw error;
    const explained = (data ?? []).flatMap((row) => {
      const outcome = isPublicationQuarantinedGuardRow(row) ? null : publishedOutcome(row);
      return outcome ? [{ row, outcome }] : [];
    });
    if (!explained.length) continue;
    const rows = explained.map(({ row }) => row);
    const excluded = await excludedSaleIds(rows);
    const reviews = aiReviewProjectionsBySaleId(await readAiReviewProjections(rows));
    for (const { row, outcome } of explained) {
      if (excluded.has(row.id)) continue;
      const sale = saleForSearchReview(row as unknown as AuctionSale, reviews[row.id], "ready");
      withdrawn.set(row.id, {
        saleId: row.id,
        heading: saleHeading(sale, sale.blocked).text,
        propertyType: sale.property_type ?? null,
        city: sale.city ?? null,
        startingPriceEur: sale.starting_price_eur ?? null,
        saleDate: sale.sale_date ?? null,
        timeZone: saleTimeZone(sale),
        outcome,
      });
    }
  }
  return withdrawn;
}
