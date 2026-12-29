import "server-only";
import { unstable_cache } from "next/cache";
import { departmentCode } from "@/lib/department-code";
import { tryPublicLoad } from "@/lib/public-load-result";
import { SITEMAP_CACHE_TAG } from "@/lib/public-sitemap.server";
import { publicSupabaseConfigurationError } from "@/lib/supabase-configuration-error";
import { createPublicSupabaseClient } from "@/lib/supabase-public.server";

/** `hearings` et `catalogue` désignent chacun une seule page, de clé vide. */
type ListingPageKind = "tribunal" | "department" | "hearings" | "catalogue";
/** La page d'une liste, telle que la base la désigne. */
export type ListingPage = { kind: ListingPageKind; key?: string };
type ListingPageRow = { kind: string; key: string; changed_at: string };

/**
 * Jour où la liste de ventes d'une page a changé pour de vrai (vente ajoutée, retirée ou passée, prix,
 * date, statut, type ou surface modifiés). La base ne l'avance pas quand un recalcul retrouve les mêmes
 * ventes (`refresh_listing_page_changes`).
 */
export type ListingPageDates = {
  /** Date de la page d'un tribunal (son code) ou d'un département (son code), si elle est connue. */
  of(page: ListingPage): string | undefined;
  /** Date la plus récente des pages d'un genre : celle de leur page d'index. */
  newest(kind: ListingPageKind): string | undefined;
};

export function listingPageDates(rows: readonly ListingPageRow[]): ListingPageDates {
  const dates = new Map<string, Map<string, string>>();
  for (const { kind, key, changed_at } of rows) {
    // Les ventes écrivent leur département par son code, parfois par son nom : une seule page.
    const page = kind === "department" ? departmentCode(key) : key;
    if (page == null) continue;
    const pages = dates.get(kind) ?? new Map<string, string>();
    const known = pages.get(page);
    if (!known || Date.parse(changed_at) > Date.parse(known)) pages.set(page, changed_at);
    dates.set(kind, pages);
  }
  return {
    of: ({ kind, key = "" }) => dates.get(kind)?.get(key),
    newest: (kind) =>
      [...(dates.get(kind)?.values() ?? [])].sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1),
  };
}

// Durée du sitemap, seul lecteur, et son étiquette : expirés ensemble.
const cachedListingPageRows = unstable_cache(
  async (): Promise<ListingPageRow[]> => {
    const client = createPublicSupabaseClient();
    if (!client) throw publicSupabaseConfigurationError();
    const { data, error } = await client.rpc("list_listing_page_changes");
    if (error) throw error;
    return data;
  },
  ["listing-page-dates", "v1"],
  { revalidate: 3_600, tags: [SITEMAP_CACHE_TAG] },
);

/** Ne lève pas : une lecture en échec ne donne aucune date, et ne retire aucune page. */
export async function loadListingPageDates(): Promise<ListingPageDates> {
  const read = await tryPublicLoad("[sitemap] Dates des listes indisponibles:", async () => ({
    rows: await cachedListingPageRows(),
  }));
  return listingPageDates(read.status === "ok" ? read.rows : []);
}
