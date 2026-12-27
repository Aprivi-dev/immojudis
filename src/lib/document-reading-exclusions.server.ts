import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { chunks } from "@/lib/chunks";

type SaleUrls = { id: string; source_url: string | null; source_urls: unknown };

/** Des adresses, plus longues que des identifiants : un paquet plus petit garde la requête courte. */
const URL_CHUNK = 20;

function urlsOf({ source_url, source_urls }: SaleUrls): string[] {
  return [source_url, ...(Array.isArray(source_urls) ? source_urls : [])].filter(
    (url): url is string => typeof url === "string" && url !== "",
  );
}

/**
 * Parmi ces ventes, celles inscrites dans `document_reading_exclusions` (opposition d'une personne nommée,
 * correction, autre motif), et celles sans URL source, où l'inscription ne se vérifie pas. Même règle que
 * la collecte : l'URL de l'exclusion est l'URL source de la vente ou l'une de celles reprises d'un doublon.
 */
export async function excludedSaleIds(sales: readonly SaleUrls[]): Promise<Set<string>> {
  const excluded = new Set<string>();
  for (const urls of chunks([...new Set(sales.flatMap(urlsOf))], URL_CHUNK)) {
    const { data, error } = await supabaseAdmin
      .from("document_reading_exclusions")
      .select("source_url")
      .in("source_url", urls);
    if (error) throw error;
    for (const row of data ?? []) excluded.add(row.source_url);
  }
  return new Set(
    sales
      .filter((sale) => !sale.source_url || urlsOf(sale).some((url) => excluded.has(url)))
      .map(({ id }) => id),
  );
}
