import { parisDateKeyOrNull } from "@/lib/paris-time";
import { isClosedSaleStatus, stateListingStatus } from "@/lib/property-characteristics";
import { isPastDueDate, saleDueDate } from "@/lib/sale-window";
import { getDisplaySurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";

/**
 * « N points à vérifier » d'une vente : l'icône du tableau de `/sales`, et la liste des points sur les
 * fiches (publique et complète). Les cartes et la liste dense ne les montrent pas.
 *
 * Rien n'est calculé ici qui ne soit déjà affiché : chaque point est un fait que la vue
 * montre ou que l'annonce signale elle-même (« Surface n.c. », « À confirmer », une procédure sur
 * laquelle les sources ne s'accordent pas). Le palier de complétude (`completeness_tier`) n'est
 * pas compté : il dit qu'une annonce est bien renseignée, jamais ce qui lui manque (le score et ses
 * entrées ne sortent pas de la base).
 *
 * Quand la donnée n'est pas fiable, il n'y a pas de point :
 * - un champ absent de la ligne (colonne non lue pour ce compte, aperçu public) n'est jamais compté
 *   comme manquant : seul un champ lu et vide l'est ;
 * - l'occupation n'est comptée que si la vue la montre (`occupancyVisible`) ;
 * - une cession de l'État sans date n'a pas de « date à confirmer » : c'est son fonctionnement ;
 * - une vente passée, retirée ou annulée n'a plus rien à vérifier avant l'audience.
 */
/**
 * Un seul verbe, « à vérifier », partout (pastille, bulle, fiche) : « à confirmer » désigne ce que
 * les cartes affichent à la place d'une valeur absente, pas ce que la personne a à faire.
 */
export type PointToVerify = {
  key: "surface" | "occupancy" | "date" | "procedure";
  label: string;
};

/** Occupation sans information : les valeurs que `occupancyLabel` affiche « Non renseigné » / « À confirmer ». */
function occupancyUnknown(status: string | null | undefined): boolean {
  if (!status) return true;
  const value = status.trim().toLowerCase();
  return value === "" || value === "unknown" || value === "inconnu";
}

/** Vente encore à venir : passée, retirée ou annulée, ses points ne sont pas évalués. */
export function hasPointsEvaluated(sale: AuctionSale, now = new Date()): boolean {
  return !isClosedSaleStatus(sale.status) && !isPastDueDate(saleDueDate(sale), now);
}

export function pointsToVerify(
  sale: AuctionSale,
  options: { occupancyVisible: boolean; now?: Date },
): PointToVerify[] {
  const now = options.now ?? new Date();
  if (!hasPointsEvaluated(sale, now)) return [];

  const due = saleDueDate(sale);
  const points: PointToVerify[] = [];
  if (sale.app_surface_m2 !== undefined && getDisplaySurface(sale).value == null) {
    points.push({ key: "surface", label: "Surface non communiquée dans l’annonce" });
  }
  if (
    options.occupancyVisible &&
    sale.occupancy_status !== undefined &&
    occupancyUnknown(sale.occupancy_status)
  ) {
    points.push({ key: "occupancy", label: "Occupation du bien à vérifier" });
  }
  if (
    sale.sale_date !== undefined &&
    parisDateKeyOrNull(due.date) == null &&
    !stateListingStatus(sale)
  ) {
    points.push({ key: "date", label: "Date de la vente à vérifier" });
  }
  if (sale.sale_verification_status === "conflict") {
    points.push({ key: "procedure", label: "Type de vente à vérifier (sources en désaccord)" });
  }
  return points;
}

/** « 1 point à vérifier », « 3 points à vérifier ». */
export function pointsToVerifyLabel(count: number): string {
  return `${count} point${count > 1 ? "s" : ""} à vérifier`;
}

/** Ancre de la fiche qui reprend les points de la pastille (`/sales/<id>#points-a-verifier`). */
export const POINTS_TO_VERIFY_ANCHOR = "points-a-verifier";

const NOT_EXHAUSTIVE =
  "La liste n’est pas exhaustive : l’absence de pastille ne signifie pas qu’il n’y a rien à vérifier.";

/** Réserve montrée avec les points : la liste dit ce que l'annonce laisse ouvert, pas tout ce qui reste à contrôler. */
export const POINTS_TO_VERIFY_NOTE = `Ces points sont ceux que l’annonce laisse ouverts. ${NOT_EXHAUSTIVE}`;

/** La même, sur la fiche d'un compte qui lit aussi les points relevés dans les pièces. */
export const PIECES_POINTS_TO_VERIFY_NOTE = `Ces points sont ceux que l’annonce ou les pièces laissent ouverts ou signalent. ${NOT_EXHAUSTIVE}`;
