import "server-only";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { extractDpe } from "@/lib/dpe";
import { formatDate } from "@/lib/format";
import { geocodeAddress, pricePerM2 } from "@/lib/geo";
import type { RentLookup } from "@/lib/rent-reference";
import { createRentLookupSession, type RentLookupSession } from "@/lib/rent-reference.server";
import { featureIncluded } from "@/lib/plans";
import { resolvePlanEntitlements } from "@/lib/entitlements.server";
import { getSales } from "@/lib/queries";
import { ForbiddenError, RateLimitError } from "@/lib/api-errors";
import {
  enforceDailyOperationLimits,
  enforceUserRateLimit,
  secondsUntilWindowEnds,
} from "@/lib/rate-limit";
import {
  DAILY_LIMIT_MESSAGE,
  DAILY_WINDOW_SECONDS,
  SALES_CSV_EXPORT_DAILY_ROWS,
} from "@/lib/rate-limit-policies";
import { cleanSaleTitle } from "@/lib/sale-title";
import {
  applyClientSearchFilters,
  dataFiltersFromSearch,
  dataSortFromSearch,
  sortClientSearchResults,
} from "@/lib/search/search-filters";
import { salesSearchToUrlRecord, type SalesSearchParams } from "@/lib/search/search-url-state";
import { listPepiteSaleIds } from "@/lib/pepite-sale-ids";
import { redactSaleTexts } from "@/lib/personal-data-filter";
import { getSaleSurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";
import { recordFeatureUsageEvent } from "@/lib/usage";
import { getPublicationVisibleSaleIds } from "@/lib/sale-publication-guard";
import { asJson } from "@/lib/supabase-json";

const EXPORT_SOURCE_LIMIT = 1_000;
const EXPORT_ROW_LIMIT = 500;

export type SalesCsvExport = {
  content: string;
  filename: string;
  rowCount: number;
};

export async function exportSalesCsv({
  auth,
  search,
  origin,
  request,
}: {
  auth: SupabaseAuthContext;
  search: SalesSearchParams;
  origin?: string | null;
  /** Requête HTTP d'origine : sert au plafond journalier par adresse. */
  request: Request;
}): Promise<SalesCsvExport> {
  const plan = await resolvePlanEntitlements(auth);
  if (!featureIncluded(plan.plan, "sales.csvExport")) {
    throw new ForbiddenError("Export CSV réservé à l’offre Analyse.");
  }
  await enforceUserRateLimit({
    userId: auth.userId,
    bucketKey: "sales.csv_export",
    limit: 6,
    windowSeconds: 60,
  });
  // Après le droit d'accès : seul un compte qui y a droit use les compteurs de son adresse et le
  // disjoncteur global. Puis le plafond de lignes du jour : chaque ligne porte une adresse.
  await enforceDailyOperationLimits({
    request,
    userId: auth.userId,
    operation: "salesCsvExport",
    launchOffer: plan.launchOffer === true,
  });
  const rowBudget = await remainingDailyExportRows(auth, "sales_csv", SALES_CSV_EXPORT_DAILY_ROWS);

  const { sales } = await resolveFilteredSales({
    auth,
    search,
    sourceLimit: EXPORT_SOURCE_LIMIT,
    rentSession: createRentLookupSession(),
  });
  // Les textes libres quittent le serveur : filtrés comme les rapports partagés.
  const rows = sales
    .slice(0, Math.min(EXPORT_ROW_LIMIT, rowBudget))
    .map((sale) => redactSaleTexts(sale));
  const content = buildSalesCsv(rows, origin);

  await recordSalesDataExport({
    auth,
    search,
    rowCount: rows.length,
    exportKind: "sales_csv",
  });

  return {
    content,
    filename: `immojudis-ventes-${new Date().toISOString().slice(0, 10)}.csv`,
    rowCount: rows.length,
  };
}

/**
 * Lignes que le compte peut encore exporter aujourd'hui (jour UTC, comme les plafonds du nombre
 * d'appels) : le plafond, moins les lignes déjà inscrites dans `sale_data_exports` pour ce type
 * d'export. À zéro, la demande est refusée (429, message quotidien). Deux exports simultanés peuvent
 * dépasser le reste de quelques lignes : le nombre d'appels par minute et par jour borne l'écart.
 */
async function remainingDailyExportRows(
  auth: SupabaseAuthContext,
  exportKind: "sales_csv",
  dailyRows: number,
): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const { data, error } = await supabaseAdmin
    .from("sale_data_exports")
    .select("row_count")
    .eq("user_id", auth.userId)
    .eq("export_kind", exportKind)
    .gte("created_at", startOfDay.toISOString())
    .limit(1_000);
  if (error) throw error;
  const used = (data ?? []).reduce((sum, row) => sum + Math.max(0, row.row_count ?? 0), 0);
  const remaining = dailyRows - used;
  if (remaining <= 0) {
    throw new RateLimitError(
      undefined,
      secondsUntilWindowEnds(DAILY_WINDOW_SECONDS),
      DAILY_LIMIT_MESSAGE,
    );
  }
  return remaining;
}

export function buildSalesCsv(sales: AuctionSale[], origin?: string | null): string {
  const headers = [
    "id",
    "titre",
    "ville",
    "departement",
    "adresse",
    "tribunal",
    "type_bien",
    "statut",
    "mise_a_prix_eur",
    "date_audience",
    "surface_m2",
    "prix_m2",
    "dpe",
    "occupation",
    "score_opportunite",
    "source",
    "url_source",
    "url_immojudis",
  ];
  const rows = sales.map((sale) => saleToCsvRow(sale, origin));
  return [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
}

/**
 * Identifiants des ventes dont la mise à prix est sous la fourchette (`list_public_sale_ids_under_market_range`,
 * liste publique). Une panne est levée : l'export ne répond jamais « aucune vente » à la place de la liste.
 */
async function listUnderRangeSaleIds(): Promise<Set<string>> {
  const { data, error } = await supabaseAdmin.rpc("list_public_sale_ids_under_market_range");
  if (error) throw error;
  return new Set(
    (Array.isArray(data) ? data : [])
      .filter((id): id is string => typeof id === "string")
      .map((id) => id.toLowerCase()),
  );
}

async function resolveFilteredSales({
  auth,
  search,
  sourceLimit,
  rentSession,
}: {
  auth: SupabaseAuthContext;
  search: SalesSearchParams;
  sourceLimit: number;
  /** Session de loyers de la requête : les lectures du filtre et des lignes rendues sont partagées. */
  rentSession: RentLookupSession;
}): Promise<{ sales: AuctionSale[]; rents: RentLookup | undefined }> {
  const center = search.aroundAddress ? await geocodeAddress(search.aroundAddress) : null;
  // Le tri de l'URL s'applique aussi aux exports: par défaut (« Mieux renseignées d'abord »),
  // l'échantillon plafonné par `sourceLimit` suit donc l'ordre par complétude puis par date.
  const sourceSales = await getSales(
    dataFiltersFromSearch(search),
    sourceLimit,
    dataSortFromSearch(search.sort, { allowInvestmentScore: true }),
    0,
    { client: auth.supabase },
  );
  // Garde de publication avant le filtre, la pagination et la sérialisation : une vente en quarantaine
  // ne sort dans aucun export, quel que soit le client qui l'a lue.
  const visibleSaleIds = await getPublicationVisibleSaleIds(sourceSales.map((sale) => sale.id));
  const visibleSourceSales = sourceSales.filter((sale) => visibleSaleIds.has(sale.id));

  // Loyers de la carte ANIL à la commune, lus avant le filtre « rendement minimal » (côté serveur : le
  // navigateur n'en reçoit pas).
  const rents = search.minYield != null ? await rentSession.load(visibleSourceSales) : undefined;
  // « Pépites seulement » et « sous la fourchette » se croisent avec leur liste publique d'identifiants, comme la
  // recherche : sans elle, le filtre ne passe aucune vente (`applyClientSearchFilters`) et l'export sortait vide.
  // Une liste illisible lève au lieu de rendre « aucune vente ».
  const [pepiteSaleIds, underRangeSaleIds] = await Promise.all([
    search.pepite
      ? listPepiteSaleIds({ rpc: (fn) => supabaseAdmin.rpc(fn) }).then((ids) => new Set(ids))
      : null,
    search.belowRange ? listUnderRangeSaleIds() : null,
  ]);
  const sales = sortClientSearchResults(
    applyClientSearchFilters(visibleSourceSales, search, center, {
      rents,
      pepiteSaleIds,
      underRangeSaleIds,
    }),
    search,
    center,
  );
  return { sales, rents };
}

async function recordSalesDataExport({
  auth,
  search,
  rowCount,
  exportKind,
}: {
  auth: SupabaseAuthContext;
  search: SalesSearchParams;
  rowCount: number;
  exportKind: "sales_csv";
}) {
  const searchSnapshot = salesSearchToUrlRecord(search);
  const { error } = await supabaseAdmin.from("sale_data_exports").insert({
    user_id: auth.userId,
    export_kind: exportKind,
    search_snapshot: asJson(searchSnapshot),
    row_count: rowCount,
  });
  if (error) throw error;

  recordFeatureUsageEvent({
    auth,
    eventKey: "sales.csv_exported",
    subjectType: "sale_search",
    metadata: {
      export_kind: exportKind,
      row_count: rowCount,
      search: searchSnapshot,
    },
  });
}

function saleToCsvRow(sale: AuctionSale, origin?: string | null): Array<string | number | null> {
  const saleSurface = getSaleSurface(sale);
  const surface = saleSurface.value;
  const ppm = pricePerM2(sale.starting_price_eur, surface, saleSurface.kind);
  const dpe = extractDpe(sale).class;

  return [
    sale.id,
    cleanSaleTitle(sale.title),
    sale.city,
    sale.department,
    sale.address,
    sale.tribunal_name ?? sale.tribunal,
    sale.property_type,
    sale.status,
    sale.starting_price_eur,
    formatDate(sale.sale_date),
    surface == null ? null : Math.round(surface * 100) / 100,
    ppm == null ? null : Math.round(ppm),
    dpe,
    sale.occupancy_status,
    sale.investment_score,
    sale.source_name ?? sale.primary_source,
    sale.source_url,
    origin ? new URL(`/sales/${sale.id}`, origin).toString() : `/sales/${sale.id}`,
  ];
}

function csvCell(value: string | number | null | undefined): string {
  if (value == null) return "";
  const normalized = String(value).replace(/\r?\n/g, " ").trim();
  const text =
    typeof value === "string" && /^[=+\-@]/.test(normalized) ? `'${normalized}` : normalized;
  if (!/[",\n;]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}
