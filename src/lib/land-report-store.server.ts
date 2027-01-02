import "server-only";
import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import type { StoredLandReport } from "@/lib/land-report-compact";
import { excludedSaleIds } from "@/lib/document-reading-exclusions.server";
import { LAND_BUILDINGS_VERSION } from "@/lib/land-planning/buildings";
import { listingPluZone } from "@/lib/land-report-coherence";
import { landLocationInputFromSale, type DocumentParcels } from "@/lib/land-report-input";
import {
  LAND_SUMMARY_VERSION,
  type LandSummary,
  type LandSummaryContext,
} from "@/lib/land-report-summary";
import type { LandLocationInput } from "@/lib/land-report-types";
import { readCadastralParcels } from "@/lib/property-report/repository";
import { asRecordOrNull } from "@/lib/guards";
import type { AppSaleRow } from "@/lib/property-reports";
import { appSaleRowToAuctionSale } from "@/lib/property-report/serialization";
import { isRiskAbout } from "@/lib/pipeline-risks";
import { propertyFamily } from "@/lib/property-type-family";
import { saleOverNotice } from "@/lib/sale-over-notice";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { listingYearBuilt } from "@/lib/property-characteristics";
import { asJson } from "@/lib/supabase-json";
import { chunks } from "@/lib/chunks";
import type { AuctionSale, SaleVenueType } from "@/lib/types";

/**
 * Dossier du terrain gardé par vente : table privée `auction_sale_land_reports` (migration 20270106000200), que ce module
 * est le seul à nommer. Il lit avec le rôle de service et ne contrôle aucun droit : une route ne l'appelle qu'après les
 * droits et la visibilité de la vente (`sale-land-report.server.ts`).
 */

type LandReportRow = Database["public"]["Tables"]["auction_sale_land_reports"];
export type LandReportInsert = LandReportRow["Insert"];

/** Refus de la base. Seul le code SQL est gardé : son message peut citer une ligne. */
export class LandReportStoreError extends Error {
  readonly code: string;

  constructor(operation: string, error: unknown) {
    const code = (error as { code?: unknown } | null)?.code;
    const known = typeof code === "string" && /^[A-Z0-9]{1,10}$/i.test(code) ? code : "unknown";
    super(`Land report ${operation} refused (code ${known})`);
    this.name = "LandReportStoreError";
    this.code = known;
  }
}

/** Ce que la vente apporte au dossier (`input`) et à son résumé (`summary`), chacun avec son empreinte. */
export type LandReportContext = {
  /** Opposition ou correction (`document_reading_exclusions`) : la vente n'a ni dossier ni résumé. */
  withheld: boolean;
  /** Dernier changement de la vente ou des références lues dans ses pièces ; 1970 si la base ne le dit pas. */
  saleUpdatedAt: string;
  input: LandLocationInput;
  inputKey: string;
  summary: LandSummaryContext;
  summaryKey: string;
  /** Ce qu'une pièce dit des parcelles, que le dossier s'en serve ou que l'annonce le dise déjà. */
  document: DocumentParcels | null;
};

const SUMMARY_VENUES: Record<SaleVenueType, LandSummaryContext["venue"]> = {
  tribunal: "court",
  notary: "notary",
  state: "state",
  online: "other",
  unknown: "other",
};

function landSummaryContext(sale: AuctionSale, now: Date): LandSummaryContext {
  return {
    propertyFamily: propertyFamily(sale.property_type),
    landSurfaceM2: sale.land_surface_m2 ?? null,
    yearBuilt: listingYearBuilt(sale),
    listingZone: listingPluZone(sale.source_description, sale.description),
    venue: SUMMARY_VENUES[getSaleProcedure(sale).venueType],
    asbestosRaised: (sale.risks ?? []).some((risk) => isRiskAbout(risk, "asbestos")),
    closed: saleOverNotice(sale, { ceiling: false, now })?.closed ?? false,
  };
}

/** Ce que lisent `landLocationInputFromSale`, `landSummaryContext` et la recherche des exclusions. */
const SALE_COLUMNS =
  "id, updated_at, source_url, source_urls, source_name, primary_source, title, description, source_description, surface_evidence, source_blocks, source_blocks_by_source, address, postal_code, city, starting_price_eur, latitude, longitude, location_precision, quality_flags, property_type, land_surface_m2, risks, status, sale_date, postponed_new_date, sale_venue_type, sale_legal_framework, sale_verification_status, sale_procedure, tribunal, tribunal_code, tribunal_name, tribunal_city, adjudication_price_eur";

/** 32 caractères d'un SHA-256 : reconnaît une entrée inchangée sans la recopier dans la table. */
function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
}

/**
 * La vente telle que le serveur la lit, pour que le dossier soit le même quelle que soit la porte qui l'ouvre : la vue d'une
 * vente débloquée ne porte pas tous les textes de l'annonce. `null` : vente introuvable.
 */
export async function readLandReportContext(
  saleId: string,
  now: Date = new Date(),
): Promise<LandReportContext | null> {
  const { data, error } = await supabaseAdmin
    .from("v_auction_sales_app")
    .select(SALE_COLUMNS)
    .eq("id", saleId)
    .maybeSingle();
  if (error) throw new LandReportStoreError("sale read", error);
  if (!data) return null;
  const withheld = await withheldIds([{ ...data, id: saleId }]);
  // Les colonnes absentes (photos, pièces, avocat…) ne servent ni au dossier ni à son résumé.
  const sale = appSaleRowToAuctionSale(data as AppSaleRow);
  const parcels = await readCadastralParcels(sale.source_url).catch((cause: unknown) => {
    throw new LandReportStoreError("parcels read", cause);
  });
  const document = await readDocumentParcels(saleId);
  const input = landLocationInputFromSale(sale, parcels, document);
  const isDocumentUsed = input.references?.some(({ source }) => source === "document");
  const summary = {
    ...landSummaryContext(sale, now),
    ...(document && isDocumentUsed ? { citingDocument: document.citing } : {}),
  };
  return {
    withheld: withheld.has(saleId),
    saleUpdatedAt: latest(data.updated_at, document?.checkedAt) ?? new Date(0).toISOString(),
    input,
    // L'ordre des références enregistrées suit leur date de mise à jour : il ne dit rien de la vente.
    inputKey: fingerprint({
      ...input,
      references: input.references?.map((reference) => JSON.stringify(reference)).sort(),
    }),
    summary,
    summaryKey: fingerprint([LAND_SUMMARY_VERSION, summary]),
    document,
  };
}

/** Une pièce relue compte comme un changement de la vente : son dossier est comparé, et refait seulement s'il diffère. */
function latest(
  updatedAt: string | null | undefined,
  checkedAt: string | null | undefined,
): string | null {
  if (!updatedAt || !checkedAt) return updatedAt ?? checkedAt ?? null;
  return Date.parse(checkedAt) > Date.parse(updatedAt) ? checkedAt : updatedAt;
}

const DOCUMENT_LABELS: Record<string, string> = {
  cahier_conditions_vente: "le cahier des conditions de vente",
  conditions_vente: "les conditions de vente",
  pv_huissier: "le procès-verbal du commissaire de justice",
  pv_notaire: "le procès-verbal du notaire",
  proces_verbal: "le procès-verbal",
  annonce_vente: "l’avis de vente",
};

type CitingDocument = NonNullable<LandSummaryContext["citingDocument"]>;

/** Les parcelles retenues dans une pièce : la vue ne rend ni une vente exclue, ni une lecture d'une règle dépassée. */
async function readDocumentParcels(
  saleId: string,
): Promise<(DocumentParcels & { citing: CitingDocument; checkedAt: string | null }) | null> {
  const { data, error } = await supabaseAdmin
    .from("auction_sale_document_parcel_refs")
    .select("parcel_refs, total_area_m2, document_type, document_url, page_number, checked_at")
    .eq("sale_id", saleId)
    .maybeSingle();
  if (error) throw new LandReportStoreError("document parcels read", error);
  const refs = Array.isArray(data?.parcel_refs) ? data.parcel_refs : [];
  const parcels = refs.flatMap((ref) => {
    const { prefix, section, number } = asRecordOrNull(ref) ?? {};
    if (typeof section !== "string" || typeof number !== "string") return [];
    // « 000 » : la pièce n'écrit pas de préfixe.
    const written = typeof prefix === "string" && prefix !== "000" ? prefix : null;
    return [{ section, number, prefix: written }];
  });
  if (!data || !parcels.length) return null;
  return {
    parcels,
    areaM2: data.total_area_m2,
    citing: {
      label: DOCUMENT_LABELS[data.document_type ?? ""] ?? "une pièce de la vente",
      page: data.page_number,
      url: data.document_url,
    },
    checkedAt: data.checked_at,
  };
}

type SaleUrls = Parameters<typeof excludedSaleIds>[0][number];

function withheldIds(sales: SaleUrls[]): Promise<Set<string>> {
  return excludedSaleIds(sales).catch((cause: unknown) => {
    throw new LandReportStoreError("exclusions read", cause);
  });
}

const STATE_COLUMNS =
  "input_key, report_version, summary_key, planning_ok, computed_at, attempted_at, failure_count, last_failure";
/** Empreintes qu'aucune vente ne porte : ligne vidée, et vente dont la préparation a échoué avant toute ligne. */
const WITHHELD_KEY = "0".repeat(32);
const UNKNOWN_KEY = "f".repeat(32);
const PAGE_SIZE = 1_000;

export type StoredLandReportState = {
  inputKey: string;
  reportVersion: string;
  /** `null` : aucun dossier n'a pu être gardé (trop lourd). */
  summaryKey: string | null;
  planningOk: boolean;
  /** Date de la partie la plus ancienne du dossier gardé. */
  computedAt: string | null;
  attemptedAt: string;
  failureCount: number;
  lastFailure: string | null;
};

type StateRow = Pick<
  LandReportRow["Row"],
  | "input_key"
  | "report_version"
  | "summary_key"
  | "planning_ok"
  | "computed_at"
  | "attempted_at"
  | "failure_count"
  | "last_failure"
>;

function stateFrom(row: StateRow): StoredLandReportState {
  return {
    inputKey: row.input_key,
    reportVersion: row.report_version,
    summaryKey: row.summary_key,
    planningOk: row.planning_ok,
    computedAt: row.computed_at,
    attemptedAt: row.attempted_at,
    failureCount: row.failure_count,
    lastFailure: row.last_failure,
  };
}

/** Ni dossier ni résumé : assez pour savoir s'il faut les charger. */
export async function readStoredLandState(saleId: string): Promise<StoredLandReportState | null> {
  const { data, error } = await supabaseAdmin
    .from("auction_sale_land_reports")
    .select(STATE_COLUMNS)
    .eq("sale_id", saleId)
    .maybeSingle();
  if (error) throw new LandReportStoreError("read", error);
  return data && stateFrom(data);
}

// Les deux colonnes `jsonb` ne sont écrites que par ce module, dans ces deux formes ; `reportVersion` dit laquelle.
export async function readStoredLandReport(
  saleId: string,
): Promise<(StoredLandReportState & { report: StoredLandReport | null }) | null> {
  const { data, error } = await supabaseAdmin
    .from("auction_sale_land_reports")
    .select(`${STATE_COLUMNS}, report` as const)
    .eq("sale_id", saleId)
    .maybeSingle();
  if (error) throw new LandReportStoreError("read", error);
  return data && { ...stateFrom(data), report: data.report as StoredLandReport | null };
}

/** Le résumé seul : le dossier, bien plus lourd, n'est pas chargé. */
export async function readStoredLandSummary(
  saleId: string,
): Promise<(StoredLandReportState & { summary: LandSummary | null }) | null> {
  const { data, error } = await supabaseAdmin
    .from("auction_sale_land_reports")
    .select(`${STATE_COLUMNS}, summary` as const)
    .eq("sale_id", saleId)
    .maybeSingle();
  if (error) throw new LandReportStoreError("read", error);
  return data && { ...stateFrom(data), summary: data.summary as LandSummary | null };
}

export async function upsertLandReport(row: LandReportInsert): Promise<void> {
  const { error } = await supabaseAdmin
    .from("auction_sale_land_reports")
    .upsert(storable(row), { onConflict: "sale_id" });
  if (error) throw new LandReportStoreError("write", error);
}

/** Un `jsonb` refuse le caractère nul et les demi-caractères que peut rendre le texte d'un PDF. */
function storable<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) =>
      typeof item === "string" ? item.replace(/\0|\p{Cs}/gu, "") : item,
    ),
  ) as T;
}

/** Vide la ligne d'une vente exclue ; sans effet si elle l'est déjà. Exclusion levée : le dossier se refait. */
export async function emptyLandReport(saleId: string, now: Date): Promise<void> {
  const { error } = await supabaseAdmin
    .from("auction_sale_land_reports")
    .update({
      input_key: WITHHELD_KEY,
      report: null,
      computed_at: null,
      summary: null,
      summary_key: null,
      planning_ok: false,
      risks_ok: false,
      failure_count: 0,
      last_failure: "withheld",
      next_check_at: now.toISOString(),
    })
    .eq("sale_id", saleId)
    .neq("input_key", WITHHELD_KEY);
  if (error) throw new LandReportStoreError("emptying", error);
}

/** Remplace le résumé, seulement si le dossier dont il vient est toujours celui de la même entrée. */
export async function updateLandSummary(
  saleId: string,
  { inputKey, summaryKey }: Pick<LandReportContext, "inputKey" | "summaryKey">,
  summary: LandSummary,
  /** Lecture du dossier dont vient ce résumé : un dossier relu entre-temps garde le sien. */
  { attemptedAt }: Pick<StoredLandReportState, "attemptedAt">,
  /** Ce même dossier, avec ses bâtiments relus : ses dates et son plafond ne changent pas. */
  report?: StoredLandReport,
): Promise<void> {
  const { error } = await supabaseAdmin
    .from("auction_sale_land_reports")
    .update(
      storable({
        summary: asJson(summary),
        summary_key: summaryKey,
        ...(report ? { report: asJson(report) } : {}),
      }),
    )
    .eq("sale_id", saleId)
    .eq("input_key", inputKey)
    .eq("attempted_at", attemptedAt)
    .not("report", "is", null);
  if (error) throw new LandReportStoreError("summary write", error);
}

/**
 * La préparation a échoué sur cette vente : elle attend `nextCheckAt` au lieu de repasser en tête. Un dossier déjà gardé
 * le reste.
 */
export async function postponeLandReport(
  saleId: string,
  attempt: { now: Date; nextCheckAt: Date; failureCount: number },
): Promise<void> {
  const row = {
    attempted_at: attempt.now.toISOString(),
    next_check_at: attempt.nextCheckAt.toISOString(),
    failure_count: attempt.failureCount,
    last_failure: "not_prepared",
  };
  const { error: insertError } = await supabaseAdmin
    .from("auction_sale_land_reports")
    .upsert(
      { ...row, sale_id: saleId, input_key: UNKNOWN_KEY, report_version: "none" },
      { onConflict: "sale_id", ignoreDuplicates: true },
    );
  if (insertError) throw new LandReportStoreError("postponing", insertError);
  const { error } = await supabaseAdmin
    .from("auction_sale_land_reports")
    .update(row)
    .eq("sale_id", saleId);
  if (error) throw new LandReportStoreError("postponing", error);
}

/** Ce que la préparation compare pour choisir ses ventes, sans charger ni dossier ni résumé. */
export type LandReportSchedule = {
  /** Vidée par une exclusion (`emptyLandReport`). */
  emptied: boolean;
  /** Dernière préparation en échec (`postponeLandReport`). */
  postponed: boolean;
  reportVersion: string;
  attemptedAt: string;
  saleReadAt: string;
  nextCheckAt: string;
  failureCount: number;
};

export async function readLandReportSchedules(): Promise<Map<string, LandReportSchedule>> {
  const rows = await readAllPages("schedules read", (from, to) =>
    supabaseAdmin
      .from("auction_sale_land_reports")
      .select(
        "sale_id, input_key, report_version, attempted_at, sale_read_at, next_check_at, failure_count, last_failure",
      )
      .order("sale_id")
      .range(from, to),
  );
  return new Map(
    rows.map((row) => [
      row.sale_id,
      {
        emptied: row.input_key === WITHHELD_KEY,
        postponed: row.last_failure === "not_prepared",
        reportVersion: row.report_version,
        attemptedAt: row.attempted_at,
        saleReadAt: row.sale_read_at,
        nextCheckAt: row.next_check_at,
        failureCount: row.failure_count,
      },
    ]),
  );
}

/** Parmi ces ventes, passées comprises, celles dont le dossier ne doit être ni gardé ni montré. */
export async function readWithheldSaleIds(saleIds: readonly string[]): Promise<Set<string>> {
  const sales: SaleUrls[] = [];
  for (const ids of chunks(saleIds)) {
    const { data, error } = await supabaseAdmin
      .from("auction_sales")
      .select("id, source_url, source_urls")
      .in("id", ids);
    if (error) throw new LandReportStoreError("sale urls read", error);
    sales.push(...(data ?? []));
  }
  return withheldIds(sales);
}

/** `updatedAt` : dernier changement de la vente ou des références lues dans ses pièces. */
export type UpcomingLandSale = { id: string; updatedAt: string | null; saleDate: string };

export async function readUpcomingLandSales(now: Date): Promise<UpcomingLandSale[]> {
  const [rows, documents] = await Promise.all([
    readAllPages("sales read", (from, to) =>
      supabaseAdmin
        .from("v_auction_sales_app")
        .select("id, updated_at, sale_date")
        .eq("status", "upcoming")
        .gt("sale_date", now.toISOString())
        .order("id")
        .range(from, to),
    ),
    readAllPages("document parcels dates read", (from, to) =>
      supabaseAdmin
        .from("auction_sale_document_parcel_refs")
        .select("sale_id, checked_at")
        .order("sale_id")
        .range(from, to),
    ),
  ]);
  const checkedAt = new Map(documents.map((row) => [row.sale_id, row.checked_at]));
  return rows.flatMap(({ id, updated_at: updatedAt, sale_date: saleDate }) =>
    id && saleDate ? [{ id, updatedAt: latest(updatedAt, checkedAt.get(id)), saleDate }] : [],
  );
}

/** Parmi ces ventes, celles dont la parcelle est retenue et dont les bâtiments n'ont pas été lus par cette version. */
export async function readSaleIdsWithoutBuildings(
  saleIds: readonly string[],
): Promise<Set<string>> {
  const found = new Set<string>();
  for (const ids of chunks(saleIds)) {
    const { data, error } = await supabaseAdmin
      .from("auction_sale_land_reports")
      .select("sale_id, level:summary->>level, buildings_version:report->buildings->>version")
      .in("sale_id", ids);
    if (error) throw new LandReportStoreError("buildings read", error);
    for (const { sale_id: saleId, level, buildings_version: version } of data ?? []) {
      const isIdentified = level === "confirmed" || level === "probable";
      if (isIdentified && version !== LAND_BUILDINGS_VERSION) found.add(saleId);
    }
  }
  return found;
}

/** Les ventes débloquées ou suivies par au moins un compte ; aucun compte n'est lu. */
export async function readAwaitedSaleIds(): Promise<Set<string>> {
  const [unlocked, followed] = await Promise.all([
    readAllPages("unlocks read", (from, to) =>
      supabaseAdmin
        .from("user_sale_unlocks")
        .select("sale_id")
        .not("sale_id", "is", null)
        .order("id")
        .range(from, to),
    ),
    readAllPages("favorites read", (from, to) =>
      supabaseAdmin.from("user_favorites").select("sale_id").order("id").range(from, to),
    ),
  ]);
  return new Set([...unlocked, ...followed].flatMap((row) => row.sale_id ?? []));
}

/** La vente a été relue et n'a pas changé d'entrée : elle ne sera comparée de nouveau qu'à sa prochaine modification. */
export async function markLandSaleRead(
  saleId: string,
  { saleUpdatedAt }: Pick<LandReportContext, "saleUpdatedAt">,
): Promise<void> {
  const { error } = await supabaseAdmin
    .from("auction_sale_land_reports")
    .update({ sale_read_at: saleUpdatedAt })
    .eq("sale_id", saleId);
  if (error) throw new LandReportStoreError("sale read mark", error);
}

async function readAllPages<T>(
  operation: string,
  readPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await readPage(rows.length, rows.length + PAGE_SIZE - 1);
    if (error) throw new LandReportStoreError(operation, error);
    rows.push(...(data ?? []));
    // PostgREST peut plafonner une page plus bas que demandé : seule une page vide termine la lecture.
    if (!data?.length) return rows;
  }
}
