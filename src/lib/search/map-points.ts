import type { AuctionSale } from "@/lib/types";

type WithId = Pick<AuctionSale, "id">;

/**
 * Points que la carte dessine quand la recherche en compte plus que `limit` : les pépites d'abord,
 * puis les ventes de la page affichée dans la liste (`pageSales`), puis les autres ventes dans l'ordre
 * reçu. Sans ce tri, couper la liste au plafond écarterait des pépites au niveau France (environ
 * 1 700 ventes pour 500 points), et la liste pourrait montrer une vente absente de la carte.
 * La page garde l'ordre de la liste, quel que soit l'ordre des points reçus : plus de ventes de la
 * page que de place après les pépites, la page perd sa fin, pas son haut.
 * La vente sélectionnée (bulle ouverte) garde sa place juste après les pépites, même hors de la page,
 * sans changer l'ordre de dessin : sélectionner un point déjà dessiné ne change donc rien.
 * Sous le plafond, rien ne change : la liste reçue elle-même, dans son ordre.
 */
export function capMapPoints<T extends WithId>(
  sales: T[],
  limit: number,
  pepiteSaleIds: ReadonlySet<string> | undefined,
  selectedSaleId: string | null,
  pageSales: readonly WithId[],
): T[] {
  if (sales.length <= limit) return sales;
  const pepites: T[] = [];
  const page = new Map<string, T | undefined>(pageSales.map((sale) => [sale.id, undefined]));
  const others: T[] = [];
  for (const sale of sales) {
    if (pepiteSaleIds?.has(sale.id.toLowerCase())) pepites.push(sale);
    else if (page.has(sale.id)) page.set(sale.id, sale);
    else others.push(sale);
  }
  const pageInMap = [...page.values()].filter((sale): sale is T => sale !== undefined);
  const ordered = [...pepites, ...pageInMap, ...others];
  const selected = ordered.filter((sale) => sale.id === selectedSaleId);
  const kept = new Set([...new Set([...pepites, ...selected, ...ordered])].slice(0, limit));
  return ordered.filter((sale) => kept.has(sale));
}
