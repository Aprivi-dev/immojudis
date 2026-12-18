import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import { formatWeekdayDate } from "@/lib/format";
import { isPastParisDay, parisDateKeyOrNull } from "@/lib/paris-time";
import type { AuctionSale } from "@/lib/types";
import { saleForSearchReview } from "./reviewed-sale";

/** Un groupe de l'agenda : un jour de vente (à Paris), les ventes passées, ou celles sans date. */
export type SalesAgendaGroup = {
  /** Clé unique dans la page : le jour, `past` ou `undated`. */
  key: string;
  /** Jour de Paris (« 2027-01-01 ») d'un groupe de jour ; `null` pour les deux autres. */
  day: string | null;
  /** « vendredi 1er janvier 2027 », « Date de vente passée » ou « Date à confirmer ». */
  label: string;
  sales: AuctionSale[];
};

/**
 * Les ventes d'une page de résultats regroupées pour l'agenda : jour après jour (à Paris), dans
 * l'ordre des jours quel que soit l'ordre reçu ; chaque jour garde l'ordre des ventes reçues.
 *
 * Le jour se lit sur la vente telle que la liste la montre (`saleForSearchReview`) : une date retenue
 * par la relecture IA va dans « Date à confirmer », comme la ligne dit « Date à confirmer ». Une vente
 * dont le jour est passé va dans « Date de vente passée », en tête : la ligne dit « Vente passée »
 * sans donner la date (`listingDateLabel`), le titre du groupe ne la donne pas non plus.
 */
export function salesAgenda(
  sales: readonly AuctionSale[],
  review: {
    aiReviewBySaleId?: Readonly<Record<string, readonly AiReviewProjectionReadModel[]>>;
    aiReviewStatus: AiReviewRequestStatus;
  },
  now: Date = new Date(),
): SalesAgendaGroup[] {
  const past: AuctionSale[] = [];
  const undated: AuctionSale[] = [];
  const days = new Map<string, AuctionSale[]>();
  for (const sale of sales) {
    const shown = saleForSearchReview(
      sale,
      review.aiReviewBySaleId?.[sale.id],
      review.aiReviewStatus,
    );
    const day = parisDateKeyOrNull(shown.sale_date);
    if (day == null) undated.push(sale);
    else if (isPastParisDay(shown.sale_date, now)) past.push(sale);
    else days.set(day, [...(days.get(day) ?? []), sale]);
  }
  return [
    ...(past.length
      ? [{ key: "past", day: null, label: "Date de vente passée", sales: past }]
      : []),
    ...[...days.keys()]
      .sort()
      .map((day) => ({ key: day, day, label: formatWeekdayDate(day), sales: days.get(day)! })),
    ...(undated.length
      ? [{ key: "undated", day: null, label: "Date à confirmer", sales: undated }]
      : []),
  ];
}

/**
 * Le nombre de ventes d'un groupe, après son titre : « 1 vente », « 3 ventes ». Quand la recherche a
 * plusieurs pages, un jour peut continuer sur la page voisine : le compte le dit (« sur cette page »).
 */
export function agendaGroupCount(count: number, paged: boolean): string {
  const sales = `${count.toLocaleString("fr-FR")} vente${count > 1 ? "s" : ""}`;
  return paged ? `${sales} sur cette page` : sales;
}
