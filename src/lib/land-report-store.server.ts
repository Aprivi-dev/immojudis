import "server-only";
import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import type { StoredLandReport } from "@/lib/land-report-compact";
import { listingPluZone } from "@/lib/land-report-coherence";
import { landLocationInputFromSale } from "@/lib/land-report-input";
import {
  LAND_SUMMARY_VERSION,
  type LandSummary,
  type LandSummaryContext,
} from "@/lib/land-report-summary";
import type { LandLocationInput } from "@/lib/land-report-types";
import { readCadastralParcels } from "@/lib/property-report/repository";
import { appSaleRowToAuctionSale } from "@/lib/property-report/serialization";
import { propertyFamily } from "@/lib/property-type-family";
import { saleOverNotice } from "@/lib/sale-over-notice";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { asJson } from "@/lib/supabase-json";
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
  input: LandLocationInput;
  inputKey: string;
  summary: LandSummaryContext;
  summaryKey: string;
};

const SUMMARY_VENUES: Record<SaleVenueType, LandSummaryContext["venue"]> = {
  tribunal: "court",
  notary: "notary",
  state: "state",
  online: "other",
  unknown: "other",
};

function landSummaryContext(sale: AuctionSale, input: LandLocationInput, now: Date) {
  return {
    propertyFamily: propertyFamily(sale.property_type),
    landSurfaceM2: sale.land_surface_m2 ?? null,
    listingZone: listingPluZone(sale.source_description, sale.description),
    venue: SUMMARY_VENUES[getSaleProcedure(sale).venueType],
    knownRiskTypes: [...new Set((sale.risks ?? []).map((risk) => risk.risk_type))].sort(),
    closed: saleOverNotice(sale, { ceiling: false, now })?.closed ?? false,
    /** Le dossier n'en garde que le nombre : le résumé nomme celles que le cadastre ne retrouve pas. */
    citedReferences: input.references,
  };
}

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
    .select("*")
    .eq("id", saleId)
    .maybeSingle();
  if (error) throw new LandReportStoreError("sale read", error);
  if (!data) return null;
  const sale = appSaleRowToAuctionSale(data);
  const parcels = await readCadastralParcels(sale.source_url).catch((cause: unknown) => {
    throw new LandReportStoreError("parcels read", cause);
  });
  const input = landLocationInputFromSale(sale, parcels);
  const summary = landSummaryContext(sale, input, now);
  return {
    input,
    // L'ordre des références enregistrées suit leur date de mise à jour : il ne dit rien de la vente.
    inputKey: fingerprint({
      ...input,
      references: input.references?.map((reference) => JSON.stringify(reference)).sort(),
    }),
    summary,
    summaryKey: fingerprint([LAND_SUMMARY_VERSION, summary]),
  };
}

const STATE_COLUMNS =
  "input_key, report_version, summary_key, planning_ok, attempted_at, failure_count, last_failure";

export type StoredLandReportState = {
  inputKey: string;
  reportVersion: string;
  /** `null` : aucun dossier n'a pu être gardé (trop lourd). */
  summaryKey: string | null;
  planningOk: boolean;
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
    attemptedAt: row.attempted_at,
    failureCount: row.failure_count,
    lastFailure: row.last_failure,
  };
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
    .upsert(row, { onConflict: "sale_id" });
  if (error) throw new LandReportStoreError("write", error);
}

/** Remplace le résumé, seulement si le dossier dont il vient est toujours celui de la même entrée. */
export async function updateLandSummary(
  saleId: string,
  { inputKey, summaryKey }: Pick<LandReportContext, "inputKey" | "summaryKey">,
  summary: LandSummary,
): Promise<void> {
  const { error } = await supabaseAdmin
    .from("auction_sale_land_reports")
    .update({ summary: asJson(summary), summary_key: summaryKey })
    .eq("sale_id", saleId)
    .eq("input_key", inputKey)
    .not("report", "is", null);
  if (error) throw new LandReportStoreError("summary write", error);
}
