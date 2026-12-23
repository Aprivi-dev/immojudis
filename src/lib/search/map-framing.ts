import { isInMetropolitanFrance, isInTerritory, OVERSEAS_TERRITORIES } from "@/lib/france-bounds";

/**
 * Les points qui servent à cadrer la carte : ceux de métropole s'il y en a, sinon ceux du territoire
 * d'outre-mer qui en compte le plus (à égalité, le premier de `OVERSEAS_TERRITORIES`). Jamais deux
 * territoires à la fois : la carte dézoomerait sur le monde. Vide si aucun point n'est en France.
 */
export function framingPoints<T extends { latitude: number; longitude: number }>(
  points: readonly T[],
): T[] {
  const metropolitan = points.filter((point) =>
    isInMetropolitanFrance(point.latitude, point.longitude),
  );
  if (metropolitan.length > 0) return metropolitan;
  return OVERSEAS_TERRITORIES.map((territory) =>
    points.filter((point) => isInTerritory(territory, point.latitude, point.longitude)),
  ).reduce((largest, group) => (group.length > largest.length ? group : largest), []);
}

/** Libellé d'un groupe de ventes sur la carte : un nombre de ventes, jamais un prix. */
export function clusterSalesLabel(count: number): string {
  return `${count.toLocaleString("fr-FR")} vente${count > 1 ? "s" : ""}`;
}
