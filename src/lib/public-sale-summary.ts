import { isPublicMarketGapBand, type PublicMarketGapBand } from "@/lib/market-gap-band";
import { isLikelyPropertyImageUrl } from "@/lib/sale-media";
import { knownSourceLabel } from "@/lib/sale-source-links";
import { withSaleTimeZones, type SaleTimeZonesClient } from "@/lib/public-sale-timezones";
import type { TimeZoneCarrier } from "@/lib/sale-timezone";
import type { AuctionSale } from "@/lib/types";
import { isUuid } from "@/lib/uuid";

/**
 * Public (signed-out) facts of ONE sale: what the catalogue card already shows,
 * looked up by identifier. Shared by the server (page, metadata) and the
 * browser (React Query) so both describe a sale the same way.
 */

type ErrorLike = { code?: string; message?: string } | null;

export type PublicSaleSummaryClient = {
  rpc: ((
    fn:
      | "get_public_sale_summary"
      | "get_public_sale_details"
      | "get_public_sale_indexability"
      | "get_public_sale_market_gap_band"
      | "get_public_sale_pepite"
      | "get_public_sale_source_name",
    args: { p_sale_id: string },
  ) => PromiseLike<{ data: unknown; error: unknown }>) &
    SaleTimeZonesClient["rpc"];
};

export type PublicSaleSummaryResult =
  /** The sale is in the public catalogue. */
  | {
      kind: "found";
      sale: AuctionSale;
      /**
       * Verdict of the database on whether the page may be indexed (only when asked for).
       * `undefined`: decide with `isIndexablePublicSale`.
       */
      indexable?: boolean;
    }
  /** The sale does not exist or is not publicly visible. */
  | { kind: "missing" };

type SummaryRow = {
  id: string;
  starting_price_eur: number | null;
  sale_venue_type: string;
  sale_verification_status: string;
  city: string | null;
  department: string | null;
  property_type: string | null;
  sale_date: string | null;
  app_surface_m2: number | null;
  app_surface_kind: string | null;
  rooms_count: number | null;
  bedrooms_count: number | null;
  bathrooms_count: number | null;
  tribunal_name: string | null;
  tribunal_city: string | null;
  /** Code du tribunal (adresse de sa page). */
  tribunal_code?: string | null;
  thumbnail_url: string | null;
  /** Statut et nouvelle date d'une vente reportée ; absents tant que la fonction ne les rend pas. */
  status?: string | null;
  postponed_new_date?: string | null;
  /** Ouverture et clôture (offres, séance) ; absentes tant que la fonction ne les rend pas. */
  sale_window?: unknown;
  sale_session?: unknown;
  /** Date of the last visible change. */
  content_changed_at?: string | null;
};

/**
 * Extra facts of the signed-out page (land, amenities, whether visits are
 * organised, how many photos and documents the full listing holds). The visit
 * text, the address and the documents themselves stay reserved to accounts.
 */
type DetailsRow = {
  land_surface_m2: number | null;
  parking_count: number | null;
  has_garden: boolean | null;
  has_terrace: boolean | null;
  has_garage: boolean | null;
  has_pool: boolean | null;
  has_air_conditioning: boolean | null;
  has_double_glazing: boolean | null;
  has_visit_dates: boolean | null;
  photo_count: number | null;
  document_count: number | null;
};

function mapPublicSaleDetails(row: DetailsRow): Partial<AuctionSale> {
  return {
    land_surface_m2: row.land_surface_m2,
    parking_count: row.parking_count,
    has_garden: row.has_garden,
    has_terrace: row.has_terrace,
    has_garage: row.has_garage,
    has_pool: row.has_pool,
    has_air_conditioning: row.has_air_conditioning,
    has_double_glazing: row.has_double_glazing,
    has_visit_dates: row.has_visit_dates,
    photo_count: row.photo_count,
    document_count: row.document_count,
  } as Partial<AuctionSale>;
}

async function fetchPublicSaleDetails(
  client: PublicSaleSummaryClient,
  id: string,
): Promise<Partial<AuctionSale>> {
  const { data, error } = await client.rpc("get_public_sale_details", { p_sale_id: id });
  if (error) throw error;
  const row = (Array.isArray(data) ? data[0] : data) as DetailsRow | null | undefined;
  return row ? mapPublicSaleDetails(row) : {};
}

/**
 * The database's own verdict (`app_private.is_indexable_public_sale`, the predicate the sitemap
 * uses too), or `undefined` for an answer outside the contract.
 */
async function fetchPublicSaleIndexability(
  client: PublicSaleSummaryClient,
  id: string,
): Promise<boolean | undefined> {
  const { data, error } = await client.rpc("get_public_sale_indexability", { p_sale_id: id });
  if (error) throw error;
  return typeof data === "boolean" ? data : undefined;
}

/**
 * Écart de la mise à prix au marché local, en trois bandes (`get_public_sale_market_gap_band`), ou
 * `undefined` : erreur, ou réponse hors contrat. C'est un enrichissement : sa panne ne change ni la
 * fiche ni son statut, elle supprime seulement la bande (jamais un chiffre à la place). Une base qui
 * n'a rien à dire répond `null`. Toute erreur est journalisée (`console.warn`, une ligne JSON) pour
 * qu'une bande qui disparaît ne passe pas inaperçue.
 */
async function fetchPublicSaleMarketGapBand(
  client: PublicSaleSummaryClient,
  id: string,
): Promise<PublicMarketGapBand | undefined> {
  try {
    const { data, error } = await client.rpc("get_public_sale_market_gap_band", { p_sale_id: id });
    if (error) {
      const { code, message } = error as NonNullable<ErrorLike>;
      warnMarketGapBand(id, code, message);
      return undefined;
    }
    return isPublicMarketGapBand(data) ? data : undefined;
  } catch (error) {
    warnMarketGapBand(id, undefined, error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

/**
 * Repère « Pépite » (`get_public_sale_pepite`) : vrai seulement quand le mode des pépites est « on » et que la
 * vente est une pépite publiable (gardes à la lecture, voir la migration 20261104100000). Jamais un montant.
 * `false` pour tout le reste : mode « shadow » ou « off », erreur ou réponse hors contrat. C'est un enrichissement : sa panne ne change ni la fiche ni son statut,
 * elle supprime seulement le repère.
 */
async function fetchPublicSalePepite(
  client: PublicSaleSummaryClient,
  id: string,
): Promise<boolean> {
  try {
    const { data, error } = await client.rpc("get_public_sale_pepite", { p_sale_id: id });
    return !error && data === true;
  } catch {
    return false;
  }
}

/**
 * Nom de la source d'origine de l'annonce (`get_public_sale_source_name`), seulement quand c'est une
 * source connue (`knownSourceLabel`) ; `undefined` sinon, y compris en erreur :
 * c'est un enrichissement, sa panne ne change ni la fiche ni son statut.
 */
async function fetchPublicSaleSourceLabel(
  client: PublicSaleSummaryClient,
  id: string,
): Promise<string | undefined> {
  try {
    const { data, error } = await client.rpc("get_public_sale_source_name", { p_sale_id: id });
    if (error) return undefined;
    return (typeof data === "string" ? knownSourceLabel(data) : null) ?? undefined;
  } catch {
    return undefined;
  }
}

function warnMarketGapBand(saleId: string, code?: string, message?: string) {
  console.warn(
    JSON.stringify({
      scope: "public-sale-market-gap-band",
      level: "warn",
      event: "rpc_failed",
      saleId,
      code: code ?? null,
      message: message ?? null,
    }),
  );
}

function mapPublicSaleSummary(row: SummaryRow & TimeZoneCarrier): AuctionSale {
  const { sale_window, sale_session } = row;
  const sale_procedure =
    sale_window === undefined
      ? row.sale_procedure
      : { ...row.sale_procedure, sale_window, sale_session };
  return {
    id: row.id,
    starting_price_eur: row.starting_price_eur,
    sale_venue_type: row.sale_venue_type,
    sale_verification_status: row.sale_verification_status,
    city: row.city,
    department: row.department,
    property_type: row.property_type,
    sale_date: row.sale_date,
    app_surface_m2: row.app_surface_m2,
    app_surface_kind: row.app_surface_kind,
    rooms_count: row.rooms_count,
    bedrooms_count: row.bedrooms_count,
    bathrooms_count: row.bathrooms_count,
    tribunal_name: row.tribunal_name,
    tribunal_city: row.tribunal_city,
    tribunal_code: row.tribunal_code ?? null,
    status: row.status ?? null,
    postponed_new_date: row.postponed_new_date ?? null,
    content_changed_at: row.content_changed_at ?? null,
    ...(sale_procedure && { sale_procedure }),
    media: isLikelyPropertyImageUrl(row.thumbnail_url)
      ? [{ type: "image", url: row.thumbnail_url }]
      : [],
  } as unknown as AuctionSale;
}

export async function fetchPublicSaleSummary(
  client: PublicSaleSummaryClient,
  id: string,
  options: { withIndexability?: boolean } = {},
): Promise<PublicSaleSummaryResult> {
  if (!isUuid(id)) return { kind: "missing" };
  const [{ data, error }, details, indexable, marketGapBand, sourceLabel, pepite] =
    await Promise.all([
      client.rpc("get_public_sale_summary", { p_sale_id: id }),
      fetchPublicSaleDetails(client, id),
      options.withIndexability ? fetchPublicSaleIndexability(client, id) : undefined,
      fetchPublicSaleMarketGapBand(client, id),
      fetchPublicSaleSourceLabel(client, id),
      fetchPublicSalePepite(client, id),
    ]);
  if (error) throw error;
  const summary = (Array.isArray(data) ? data[0] : data) as SummaryRow | null | undefined;
  const [row] = await withSaleTimeZones(client, summary ? [summary] : []);
  return row
    ? {
        kind: "found",
        sale: {
          ...mapPublicSaleSummary(row),
          ...details,
          ...(marketGapBand === undefined ? {} : { market_gap_band: marketGapBand }),
          ...(sourceLabel === undefined ? {} : { source_label: sourceLabel }),
          // Absent (jamais `false`) hors pépite : la page d'une vente ordinaire ne change pas d'un octet.
          ...(pepite ? { pepite: true } : {}),
        },
        ...(indexable === undefined ? {} : { indexable }),
      }
    : { kind: "missing" };
}
