import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { aiReviewProjectionsBySaleId } from "@/lib/ai-review-guard";
import { readAiReviewProjections } from "@/lib/ai-review-projections.server";
import { WITHDRAWN_FROM_CATALOGUE_LABEL } from "@/lib/catalogue-withdrawn-label";
import { chunks } from "@/lib/chunks";
import { excludedSaleIds } from "@/lib/document-reading-exclusions.server";
import { errorCode } from "@/lib/log-error-code";
import { SALE_CHANGE_REASON_UNEXPLAINED } from "@/lib/sale-change-display";
import type { SaleChangeEventSummary } from "@/lib/sale-change-monitor";
import { saleHeading } from "@/lib/sale-heading";
import {
  isPublicationQuarantinedGuardRow,
  isWithdrawnStatus,
  PUBLICATION_QUARANTINE_SELECT,
  SalePublicationUnavailableError,
} from "@/lib/sale-publication-guard";
import { saleTimeZone } from "@/lib/sale-timezone";
import { saleForSearchReview } from "@/lib/search/reviewed-sale";
import type { AuctionSale } from "@/lib/types";
import type { WithdrawnSale } from "@/lib/withdrawn-sales";

/**
 * « Retirée » par `withdraw_missing_source_sales` : la vente a été passée en `withdrawn` parce qu'elle
 * manquait aux deux derniers inventaires complets de sa source (`raw_payload.source_absence`). C'est
 * une absence, pas un retrait annoncé par la source.
 */
export function withdrawnBySourceAbsence(status: string | null, sourceAbsence: unknown): boolean {
  return (
    status === "withdrawn" &&
    sourceAbsence !== null &&
    typeof sourceAbsence === "object" &&
    !Array.isArray(sourceAbsence)
  );
}

/**
 * Ce qui est arrivé à la vente, quand la collecte l'a écrit : l'absence de l'annonce à sa source
 * (`withdrawnBySourceAbsence`), ou le statut lu dans l'annonce (`raw_payload.status`), le même que
 * celui de la vente. `null` sinon : un statut posé autrement ne dit pas pourquoi la vente est retirée.
 */
function publishedOutcome(row: {
  status: string | null;
  listing_status: string | null;
  source_absence: unknown;
}): WithdrawnSale["outcome"] | null {
  const { status, listing_status, source_absence } = row;
  if (status !== "cancelled" && status !== "withdrawn") return null;
  if (withdrawnBySourceAbsence(status, source_absence)) return "source_absence";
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

/** `readWithdrawnSales` pour un écran qui s'affiche sans elles : une lecture en échec n'en nomme aucune. */
export async function readWithdrawnSalesOrNone(
  saleIds: readonly string[],
): Promise<Map<string, WithdrawnSale>> {
  try {
    return await readWithdrawnSales(saleIds);
  } catch (error) {
    console.warn("[ventes retirées] Lecture impossible:", errorCode(error));
    return new Map();
  }
}

/**
 * Parmi ces ventes, celles dont le site peut parler au compte : en ligne ou passées, ou retirées et rendues
 * par `readWithdrawnSales`. Les autres (retirée sans explication, en quarantaine, introuvable) manquent
 * toutes de la même façon. `readExplained` : avec `readWithdrawnSales`, une lecture des retraits en échec lève une
 * erreur ; par défaut, elle laisse les ventes retirées manquer.
 */
export async function readAnswerableSaleIds(
  saleIds: readonly string[],
  readExplained = readWithdrawnSalesOrNone,
): Promise<Set<string>> {
  const answerable = new Set<string>();
  const withdrawn: string[] = [];
  for (const ids of chunks([...new Set(saleIds)])) {
    const { data, error } = await supabaseAdmin
      .from("auction_sales")
      .select(`id,${PUBLICATION_QUARANTINE_SELECT}` as const)
      .in("id", ids);
    if (error) throw error;
    for (const row of data ?? []) {
      if (isPublicationQuarantinedGuardRow(row)) continue;
      if (isWithdrawnStatus(row.status)) withdrawn.push(row.id);
      else answerable.add(row.id);
    }
  }
  for (const id of (await readExplained(withdrawn)).keys()) answerable.add(id);
  return answerable;
}

/** Refuse une vente déjà lue, retirée ou annulée, que `readWithdrawnSales` ne rend pas : elle est introuvable. */
export async function assertWithdrawalExplained(saleId: string, status: unknown): Promise<void> {
  if (isWithdrawnStatus(status) && !(await readWithdrawnSalesOrNone([saleId])).has(saleId)) {
    throw new SalePublicationUnavailableError();
  }
}

/** Les ventes que `readAnswerableSaleIds` ne rend pas. Une lecture en échec les rend toutes. */
export async function readUnexplainedSaleIds(saleIds: readonly string[]): Promise<Set<string>> {
  try {
    const answerable = await readAnswerableSaleIds(saleIds);
    return new Set(saleIds.filter((id) => !answerable.has(id)));
  } catch (error) {
    console.warn("[ventes retirées] Lecture impossible:", errorCode(error));
    return new Set(saleIds);
  }
}

function isWithdrawal({ eventKind, changeSummary }: SaleChangeEventSummary): boolean {
  return (
    eventKind === "status_changed" &&
    isWithdrawnStatus(String(changeSummary.currentValue).toLowerCase())
  );
}

/** Le même retrait pour toutes les ventes dont rien ne peut être dit, quel que soit le motif enregistré. */
function neutralWithdrawal(event: SaleChangeEventSummary): SaleChangeEventSummary {
  return {
    ...event,
    severity: "important",
    summaryLabel: WITHDRAWN_FROM_CATALOGUE_LABEL,
    changeSummary: { ...event.changeSummary, reason: SALE_CHANGE_REASON_UNEXPLAINED },
  };
}

/**
 * Les changements de la copie du compte, tous gardés. Les passages à « annulée » ou « retirée » dont rien ne peut
 * être dit (`readUnexplainedSaleIds`) y sont neutres.
 */
export async function withNeutralWithdrawals(
  events: readonly SaleChangeEventSummary[],
): Promise<SaleChangeEventSummary[]> {
  const saleIds = [...new Set(events.filter(isWithdrawal).map(({ saleId }) => saleId))];
  const unexplained = saleIds.length ? await readUnexplainedSaleIds(saleIds) : new Set();
  return events.map((event) =>
    isWithdrawal(event) && unexplained.has(event.saleId) ? neutralWithdrawal(event) : event,
  );
}

/**
 * Les changements des emails : une vente dont le site ne dit rien n'y a que son retrait, neutre. Une lecture en
 * échec lève une erreur, pour qu'aucun email ne parte sans les changements des autres ventes.
 */
export async function emailedSaleChanges(
  events: readonly SaleChangeEventSummary[],
): Promise<SaleChangeEventSummary[]> {
  const saleIds = events.map(({ saleId }) => saleId);
  const answerable = await readAnswerableSaleIds(saleIds, readWithdrawnSales);
  return events.flatMap((event) => {
    if (answerable.has(event.saleId)) return [event];
    return isWithdrawal(event) ? [neutralWithdrawal(event)] : [];
  });
}
