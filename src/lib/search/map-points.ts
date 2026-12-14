import type { AuctionSale } from "@/lib/types";

type WithId = Pick<AuctionSale, "id">;

/**
 * Points que la carte dessine quand la recherche en compte plus que `limit` : les pépites d'abord,
 * puis les ventes de la page affichée dans la liste (`pageSales`, dans l'ordre de la liste), puis les
 * autres ventes dans l'ordre reçu. Sans ce tri, couper la liste au plafond écarterait des pépites au
 * niveau France (environ 1 700 ventes pour 500 points), et la liste pourrait montrer une vente
 * absente de la carte.
 * Plus de ventes de la page que de place après les pépites : les pépites restent prioritaires et la
 * page perd sa fin, pas son haut (les points arrivent triés par identifiant, d'où l'ordre de la liste).
 * Sous le plafond, rien ne change : la liste reçue elle-même, dans son ordre.
 */
export function capMapPoints<T extends WithId>(
  sales: T[],
  limit: number,
  pepiteSaleIds: ReadonlySet<string> | undefined,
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
  return [...pepites, ...pageInMap, ...others].slice(0, limit);
}
