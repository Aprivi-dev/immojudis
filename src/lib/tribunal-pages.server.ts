import "server-only";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import type { DepartmentSale } from "@/lib/department-pages";
import { readPostponedNewDates } from "@/lib/postponed-sale.server";
import { createPublicSupabaseClient } from "@/lib/supabase-public.server";
import { TRIBUNAL_PAGE_LISTED_SALES } from "@/lib/tribunal-pages";
import { dedupeHearings, mapHearingRows, type UpcomingHearingRow } from "@/lib/upcoming-hearings";
import { parseFiniteNumber as finite } from "@/lib/finite-number";
import { ConfigurationError } from "@/lib/api-errors";
import { saleTimeZone, type TimeZoneCarrier } from "@/lib/sale-timezone";
import { withSaleTimeZones } from "@/lib/public-sale-timezones";

/**
 * Prochaines ventes d'un tribunal, lues comme un visiteur anonyme avec la fonction publique
 * `get_public_tribunal_sales` (même règle de visibilité que les cartes de la recherche et que
 * l'activité par tribunal : les chiffres de la page et sa liste parlent des mêmes ventes). Aucune
 * adresse exacte n'en sort.
 */
export const TRIBUNAL_SALES_REVALIDATE_SECONDS = 3_600;
export const TRIBUNAL_SALES_CACHE_TAG = "tribunal-pages";

/** Ligne de `get_public_tribunal_sales` : numeric arrive parfois en chaîne de PostgREST. */
export type TribunalSaleRow = TimeZoneCarrier & {
  id: string;
  city: string | null;
  department: string | null;
  property_type: string | null;
  sale_date: string | null;
  starting_price_eur: number | string | null;
  surface_m2: number | string | null;
  status: string | null;
  /**
   * Identifiant de groupe : le plus petit identifiant des lignes de la liste qui partagent une adresse
   * source normalisée (de proche en proche). Il reconnaît la même vente publiée deux fois sans rien
   * révéler de l'adresse.
   */
  source_group: string;
};

type TribunalRpcClient = {
  rpc: (
    fn: "get_public_tribunal_sales",
    args: { p_tribunal_code: string; p_limit: number },
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

function tribunalSaleStatus(status: string | null): DepartmentSale["status"] {
  if (status === "postponed") return "postponed";
  return status == null || status.trim() === "" || status === "unknown" ? "unknown" : "scheduled";
}

/** Date de repli d'une vente sans date, pour l'ordre seulement : elle passe après les datées. */
const UNDATED_SORT_DATE = "9999-12-31T00:00:00Z";

/**
 * Écarte les ventes publiées deux fois, avec la règle de la page « Audiences à venir »
 * (`dedupeHearings`) : seule une identité certaine réunit deux lignes (même identifiant, ou même
 * groupe d'adresses sources). La commune, le type, la surface, la date et le prix ne suffisent pas :
 * deux lots distincts peuvent les partager, et mieux vaut une vente affichée deux fois qu'une vente
 * qui manque. La première ligne (la plus proche, puis la plus petite identité) est gardée ; l'ordre
 * de la liste reçue est conservé.
 */
function dedupeTribunalSaleRows(rows: readonly TribunalSaleRow[]): TribunalSaleRow[] {
  const identities = mapHearingRows(
    rows.map(
      (row): UpcomingHearingRow => ({
        id: row.id,
        // Seul l'ordre de choix du doublon à garder s'en sert ; la date affichée reste celle de la ligne.
        sale_date: row.sale_date ?? UNDATED_SORT_DATE,
        date_only: true,
        property_type: row.property_type,
        city: row.city,
        department: row.department,
        tribunal_code: "tribunal",
        tribunal_name: null,
        tribunal_city: null,
        starting_price_eur: null,
        source_group: row.source_group,
        total_count: null,
      }),
    ),
  );
  // Une ligne à la date illisible n'est pas une identité : elle reste, comme une audience inconnue.
  const kept = new Set(dedupeHearings(identities).map((hearing) => hearing.id));
  const known = new Set(identities.map((hearing) => hearing.id));
  const emitted = new Set<string>();
  return rows.filter((row) => {
    // Deux lignes de même identifiant : la première seulement.
    if (known.has(row.id) && (!kept.has(row.id) || emitted.has(row.id))) return false;
    emitted.add(row.id);
    return true;
  });
}

/**
 * Une vente reportée n'a plus de date valable : la page ne l'annonce pas comme prochaine audience.
 * Un statut que la base ne connaît pas (`unknown`, ou absent) reste `unknown` : il n'est pas
 * présenté comme une vente à venir confirmée. Une vente publiée par deux sources n'y figure qu'une
 * fois (voir `dedupeTribunalSaleRows`).
 */
export function mapTribunalSaleRows(
  rows: readonly TribunalSaleRow[],
  newDates: ReadonlyMap<string, string> = new Map(),
): DepartmentSale[] {
  return dedupeTribunalSaleRows(rows).map((row) => {
    const timeZone = saleTimeZone(row);
    return {
      id: row.id,
      city: row.city,
      propertyType: row.property_type,
      saleDate: row.sale_date,
      ...(timeZone && { timeZone }),
      startingPriceEur: finite(row.starting_price_eur),
      surfaceM2: finite(row.surface_m2),
      // La fonction ne rend que des ventes au tribunal.
      venueType: "tribunal" as const,
      status: tribunalSaleStatus(row.status),
      postponedNewDate: newDates.get(row.id),
    };
  });
}

type ReadTribunalSales = {
  sales: DepartmentSale[];
  /** Lignes reçues de la base, avant dédoublonnage : à comparer à la limite de lecture. */
  received: number;
};

async function readTribunalSales(tribunalCode: string): Promise<ReadTribunalSales> {
  const client = createPublicSupabaseClient();
  if (!client) throw new ConfigurationError("Supabase n'est pas configuré côté serveur.");
  const { data, error } = await (client as unknown as TribunalRpcClient).rpc(
    "get_public_tribunal_sales",
    { p_tribunal_code: tribunalCode, p_limit: TRIBUNAL_PAGE_LISTED_SALES },
  );
  if (error) throw error;
  const rows = await withSaleTimeZones(client, (data ?? []) as TribunalSaleRow[]);
  const newDates = await readPostponedNewDates(
    rows.filter((row) => tribunalSaleStatus(row.status) === "postponed").map((row) => row.id),
  );
  return { sales: mapTribunalSaleRows(rows, newDates), received: rows.length };
}

// Une lecture par heure, tribunal par tribunal. Une erreur n'est jamais mise en cache.
// « v4 » : la nouvelle date des ventes reportées.
const cachedTribunalSales = unstable_cache(readTribunalSales, ["tribunal-pages", "sales", "v4"], {
  revalidate: TRIBUNAL_SALES_REVALIDATE_SECONDS,
  tags: [TRIBUNAL_SALES_CACHE_TAG],
});

export type TribunalSalesResult = ({ status: "ok" } & ReadTribunalSales) | { status: "error" };

/**
 * Les prochaines ventes d'un tribunal. Ne lève pas : la base peut être indisponible ; la page garde
 * alors ses chiffres, qui viennent d'ailleurs, et renvoie vers la recherche. Une seule lecture par rendu :
 * les métadonnées et la page la partagent, même quand le cache de données est vide.
 */
export const tryLoadTribunalSales = cache(
  async (tribunalCode: string): Promise<TribunalSalesResult> => {
    try {
      return { status: "ok", ...(await cachedTribunalSales(tribunalCode)) };
    } catch (error) {
      console.warn("[tribunaux] Ventes du tribunal indisponibles:", tribunalCode, error);
      return { status: "error" };
    }
  },
);
