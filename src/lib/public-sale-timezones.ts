import type { TimeZoneCarrier } from "@/lib/sale-timezone";

/**
 * Fuseau des ventes d'outre-mer lues par les fonctions publiques, dont les colonnes fixes ne le portent
 * pas (`get_public_sale_timezones`). Sans import serveur : la recherche d'aperçu le lit aussi dans le
 * navigateur.
 */
export type SaleTimeZonesClient = {
  rpc: (
    fn: "get_public_sale_timezones",
    args: { p_sale_ids: string[] },
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

/** Ce que la fonction lit au plus par appel. */
const MAX_IDS = 100;

/**
 * La vente peut avoir son propre fuseau : son département n'est pas en métropole, ou manque. Le fuseau
 * lui-même n'est jamais déduit du département, ce test évite seulement une lecture inutile.
 */
export function mayHaveTimeZone(sale: { department?: string | null }): boolean {
  return !/^(?:\d{2}|2[AB])$/i.test(sale.department ?? "");
}

/** Fonction absente : le site est déployé avant la migration, les heures restent à Paris. */
function isMissingFunction(error: unknown): boolean {
  const { code } = (error ?? {}) as { code?: unknown };
  return code === "PGRST202" || code === "42883";
}

/**
 * Les mêmes lignes, avec le fuseau des ventes d'outre-mer là où `saleTimeZone` le lit. Aucun appel pour
 * une liste de métropole. Une panne est levée : une heure fausse ne doit pas rester en cache.
 */
export async function withSaleTimeZones<T extends { id: string; department?: string | null }>(
  client: SaleTimeZonesClient,
  rows: readonly T[],
): Promise<(T & TimeZoneCarrier)[]> {
  const ids = rows.filter(mayHaveTimeZone).map((row) => row.id);
  const zones = new Map<string, string>();
  for (let start = 0; start < ids.length; start += MAX_IDS) {
    const { data, error } = await client.rpc("get_public_sale_timezones", {
      p_sale_ids: ids.slice(start, start + MAX_IDS),
    });
    if (isMissingFunction(error)) break;
    if (error) throw error;
    for (const row of (data ?? []) as { sale_id: string; sale_timezone: string }[]) {
      zones.set(row.sale_id, row.sale_timezone);
    }
  }
  return rows.map((row) => {
    const sale_timezone = zones.get(row.id);
    return sale_timezone ? { ...row, sale_procedure: { sale_timezone } } : row;
  });
}
