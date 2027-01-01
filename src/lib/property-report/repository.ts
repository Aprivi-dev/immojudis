import "server-only";
import { redactDocumentLabel, redactPersonalText } from "@/lib/personal-data-filter";
import { isActiveComparableSale } from "@/lib/sale-window";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { type StructuredCadastralParcel } from "@/lib/cadastre-analysis";
import { type StructuredDpeDiagnostic } from "@/lib/dpe";
import { getSaleSurface } from "@/lib/surface";
import { type StructuredUrbanPlanningSignal } from "@/lib/urban-planning-analysis";
import { recordFeatureUsageEvent } from "@/lib/usage";
import {
  buildValuationBacktestForSale,
  type ValuationBacktestResult,
} from "@/lib/valuation-backtest";
import type { AuctionSale } from "@/lib/types";
import {
  ActiveComparableSales,
  AppSaleRow,
  CadastreParcelRow,
  SupabaseClient,
  UrbanPlanningSignalRow,
} from "../property-reports";
import { SAVED_REPORT_COLUMNS, type SavedReportRow } from "./saved-report";
import { appSaleRowToAuctionSale } from "./serialization";
import {
  SalePublicationUnavailableError,
  assertSalePublicationVisible,
  getPublicationVisibleSaleIds,
} from "@/lib/sale-publication-guard";
import { readAnswerableSaleIds } from "@/lib/withdrawn-sales.server";
import { dpeDiagnosticRowToStructured as dpeDiagnosticRowToAnalysis } from "@/lib/dpe-diagnostic-row";
import { NotFoundError } from "@/lib/api-errors";
import { errorDetailForLog } from "@/lib/error-detail-for-log";
import { DETAIL_VIEW, DISCOVERY_VIEW } from "@/lib/sale-views";
import {
  comparisonScopes,
  filterComparisonScope,
  type ComparisonScope,
} from "@/lib/comparison-scopes";

export async function getSale(supabase: SupabaseClient, saleId: string): Promise<AuctionSale> {
  const { data, error } = await supabase
    .from("v_auction_sales_app")
    .select("*")
    .eq("id", saleId)
    .maybeSingle();

  if (error) throw error;
  if (!data?.id) throw new SalePublicationUnavailableError();

  // Public share links and some server workflows use the service-role client.
  // Re-check the source row outside the curated view so status and the
  // publication marker remain effective when RLS is bypassed.
  await assertSalePublicationVisible(saleId);

  return appSaleRowToAuctionSale(data);
}

/**
 * The sales still on offer around `sale`, read with the account's session in `view`: the full view
 * for the offer, the redacted catalogue (`DISCOVERY_VIEW`) for the unlock of one sale.
 */
export async function getActiveComparableSales(
  supabase: SupabaseClient,
  sale: AuctionSale,
  view: typeof DETAIL_VIEW | typeof DISCOVERY_VIEW,
): Promise<ActiveComparableSales> {
  const scopes = comparisonScopes({
    city: sale.city,
    department: sale.department,
    tribunalCode: sale.tribunal_code,
    propertyType: sale.property_type,
  });
  const byId = new Map<string, AuctionSale>();
  const usedLabels: string[] = [];
  const nowIso = new Date().toISOString();

  for (const scope of scopes) {
    const rows = await queryActiveComparableSales({
      supabase,
      view,
      sale,
      scope,
      nowIso,
      limit: 8,
    });
    if (rows.length) usedLabels.push(scope.label);
    for (const row of rows) {
      const comparable = appSaleRowToAuctionSale(row);
      if (comparable.id && comparable.id !== sale.id && !byId.has(comparable.id)) {
        byId.set(comparable.id, comparable);
      }
    }
    if (byId.size >= 8) break;
  }

  const visibleSaleIds = await getPublicationVisibleSaleIds([...byId.keys()]);
  const visibleSales = [...byId.values()].filter((comparable) => visibleSaleIds.has(comparable.id));

  return {
    scopeLabel: usedLabels.length
      ? usedLabels.length === 1
        ? usedLabels[0]
        : `Périmètre élargi : ${usedLabels.slice(0, 3).join(" · ")}`
      : "Aucun périmètre actif trouvé",
    sales: visibleSales.slice(0, 12),
  };
}

export async function getCadastralParcels(
  sourceUrl: string | null | undefined,
): Promise<StructuredCadastralParcel[]> {
  try {
    return await readCadastralParcels(sourceUrl);
  } catch (error) {
    console.warn("Unable to load cadastral parcels for report", {
      sourceUrl,
      message: errorDetailForLog(error),
    });
    return [];
  }
}

/** Les mêmes parcelles ; une lecture en échec lève une erreur, pour qui ne doit pas la prendre pour « aucune parcelle ». */
export async function readCadastralParcels(
  sourceUrl: string | null | undefined,
): Promise<StructuredCadastralParcel[]> {
  if (!sourceUrl) return [];

  const { data, error } = await supabaseAdmin
    .from("auction_cadastre_parcels")
    .select("*")
    .eq("source_url", sourceUrl)
    .order("confidence", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(8);

  if (error) throw error;
  return (data ?? []).map(cadastreParcelRowToAnalysis);
}

function cadastreParcelRowToAnalysis(row: CadastreParcelRow): StructuredCadastralParcel {
  return {
    parcelKey: row.parcel_key ?? null,
    parcelId: row.parcel_id ?? null,
    codeInsee: row.code_insee ?? null,
    department: row.department ?? null,
    city: row.city ?? null,
    section: row.section ?? null,
    parcelNumber: row.parcel_number ?? null,
    surfaceM2: row.surface_m2 ?? null,
    centroidLat: row.centroid_lat ?? null,
    centroidLng: row.centroid_lng ?? null,
    matchKind: row.match_kind ?? null,
    confidence: row.confidence ?? null,
    sourceApi: row.source_api ?? null,
  };
}

export async function getDpeDiagnostics(
  sourceUrl: string | null | undefined,
): Promise<StructuredDpeDiagnostic[]> {
  if (!sourceUrl) return [];

  const { data, error } = await supabaseAdmin
    .from("auction_sale_dpe_matches")
    .select("*")
    .eq("source_url", sourceUrl)
    .order("confidence", { ascending: false })
    .order("established_at", { ascending: false, nullsFirst: false })
    .limit(8);

  if (error) {
    console.warn("Unable to load DPE diagnostics for report", {
      sourceUrl,
      message: error.message,
    });
    return [];
  }

  return (data ?? []).map(dpeDiagnosticRowToAnalysis);
}

export async function getUrbanPlanningSignals(
  sourceUrl: string | null | undefined,
): Promise<StructuredUrbanPlanningSignal[]> {
  if (!sourceUrl) return [];

  const { data, error } = await supabaseAdmin
    .from("auction_urban_planning_signals")
    .select("*")
    .eq("source_url", sourceUrl)
    .order("confidence", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(16);

  if (error) {
    console.warn("Unable to load urban planning signals for report", {
      sourceUrl,
      message: error.message,
    });
    return [];
  }

  // Rows built from `risk_notes` (the pipeline's own risk summary, no longer a source) stay hidden until
  // the pipeline rewrites the sale's signals.
  return (data ?? [])
    .map(urbanPlanningSignalRowToAnalysis)
    .filter((signal) => signal.sourceKind !== "risk");
}

function urbanPlanningSignalRowToAnalysis(
  row: UrbanPlanningSignalRow,
): StructuredUrbanPlanningSignal {
  // Extrait et libellé viennent d'une pièce ou de l'annonce : même filtre des textes que le rapport.
  const shown = (label: string | null) => label && redactDocumentLabel(label, row.document_url);
  const documentLabel = shown(row.document_label);
  // L'extrait d'une pièce sans texte lu reprend son type, qui n'est pas montré, et son libellé.
  const unread = `${row.document_type} ${row.document_label}`;
  const excerpt =
    row.document_label && documentLabel
      ? row.excerpt?.replace(
          row.excerpt === unread ? unread : row.document_label,
          () => documentLabel,
        )
      : row.excerpt;
  return {
    signalKey: row.signal_key,
    signalKind: normalizeUrbanPlanningSignalKind(row.signal_kind),
    label: row.label ?? null,
    status: row.status === "documented" ? "documented" : "to_verify",
    priority: normalizeUrbanPlanningPriority(row.priority),
    sourceName: shown(row.source_name) ?? null,
    sourceKind: row.source_kind ?? null,
    documentUrl: row.document_url ?? null,
    documentLabel: documentLabel ?? null,
    documentType: row.document_type ?? null,
    pageNumber: row.page_number ?? null,
    excerpt: redactPersonalText(excerpt) ?? null,
    action: row.action ?? null,
    confidence: row.confidence ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

function normalizeUrbanPlanningSignalKind(
  value: string,
): StructuredUrbanPlanningSignal["signalKind"] {
  if (
    value === "zoning" ||
    value === "permit" ||
    value === "servitude" ||
    value === "coownership" ||
    value === "usage" ||
    value === "public_record"
  ) {
    return value;
  }
  return "public_record";
}

function normalizeUrbanPlanningPriority(value: string): StructuredUrbanPlanningSignal["priority"] {
  if (value === "high" || value === "medium" || value === "low") return value;
  return "medium";
}

export async function getValuationBacktestForReport(
  sale: AuctionSale,
): Promise<ValuationBacktestResult | null> {
  try {
    return await buildValuationBacktestForSale({
      sale: {
        department: sale.department ?? null,
        propertyType: sale.property_type ?? null,
        surfaceM2: getSaleSurface(sale).value,
        latitude: sale.latitude ?? null,
        longitude: sale.longitude ?? null,
      },
    });
  } catch (error) {
    console.warn("Unable to build valuation backtest for report", {
      sourceUrl: sale.source_url,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

async function queryActiveComparableSales({
  supabase,
  view,
  sale,
  scope,
  nowIso,
  limit,
}: {
  supabase: SupabaseClient;
  view: typeof DETAIL_VIEW | typeof DISCOVERY_VIEW;
  sale: AuctionSale;
  scope: ComparisonScope;
  nowIso: string;
  limit: number;
}): Promise<AppSaleRow[]> {
  const query = filterComparisonScope(
    supabase
      .from(view as typeof DETAIL_VIEW)
      .select("*")
      .not("id", "is", null)
      .or(
        `sale_date.gte.${nowIso.slice(0, 10)},sale_procedure->sale_window.not.is.null,sale_procedure->sale_session.not.is.null`,
      )
      .order("sale_date", { ascending: true })
      .order("id", { ascending: true }),
    scope,
    sale.id,
  );

  const matches: AppSaleRow[] = [];
  const batchSize = 64;
  const now = new Date(nowIso);
  for (let offset = 0; matches.length < limit; offset += batchSize) {
    const { data, error } = await query.range(offset, offset + batchSize - 1);
    if (error) throw error;
    const rows = data ?? [];
    matches.push(
      ...rows.filter((row) => isActiveComparableSale(appSaleRowToAuctionSale(row), now)),
    );
    if (rows.length < batchSize) break;
  }
  return matches.slice(0, limit);
}

/**
 * Parmi ces ventes, celles dont les rapports enregistrés restent ouverts à leur propriétaire (liste et lecture ; le
 * PDF demande en plus une vente en ligne). Seul endroit qui en décide : `getPublicationVisibleSaleIds(saleIds)` à la
 * place rouvre ceux de toute vente retirée ou annulée, hors quarantaine.
 */
export function saleIdsWithOpenReports(saleIds: readonly string[]): Promise<Set<string>> {
  return readAnswerableSaleIds(saleIds);
}

export async function getReport(
  supabase: SupabaseClient,
  userId: string,
  reportId: string,
): Promise<SavedReportRow> {
  const { data, error } = await supabase
    .from("saved_property_reports")
    .select(SAVED_REPORT_COLUMNS)
    .eq("id", reportId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw error;
  if (!data) throw new NotFoundError("Rapport introuvable.");
  if (!(await saleIdsWithOpenReports([data.sale_id])).size) {
    throw new SalePublicationUnavailableError();
  }
  return data;
}

/** The sale of an owned report, as the session reads it; absent: « introuvable ». */
export async function getReportSaleId(
  supabase: SupabaseClient,
  userId: string,
  reportId: string,
): Promise<string> {
  const { data, error } = await supabase
    .from("saved_property_reports")
    .select("sale_id")
    .eq("id", reportId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw error;
  if (!data) throw new NotFoundError("Rapport introuvable.");
  return data.sale_id;
}

export async function getExistingReportId(
  supabase: SupabaseClient,
  userId: string,
  saleId: string,
  reportKind: SavedReportRow["report_kind"],
): Promise<string | null> {
  const { data, error } = await supabase
    .from("saved_property_reports")
    .select("id")
    .eq("user_id", userId)
    .eq("sale_id", saleId)
    .eq("report_kind", reportKind)
    .maybeSingle();

  if (error) throw error;
  return data?.id ?? null;
}

export async function recordPdfExport(auth: SupabaseAuthContext, report: SavedReportRow) {
  const now = new Date().toISOString();
  const { error: insertError } = await supabaseAdmin.from("property_report_exports").insert({
    report_id: report.id,
    user_id: auth.userId,
    export_format: "pdf",
  });
  if (insertError) throw insertError;

  const { error: updateError } = await supabaseAdmin
    .from("saved_property_reports")
    .update({
      export_count: report.export_count + 1,
      last_exported_at: now,
    })
    .eq("id", report.id)
    .eq("user_id", auth.userId);
  if (updateError) throw updateError;

  recordFeatureUsageEvent({
    auth,
    eventKey: "property_report.pdf_exported",
    subjectType: "saved_property_report",
    subjectId: report.id,
    metadata: {
      export_format: "pdf",
      sale_id: report.sale_id,
    },
  });
}
