import {
  saleBlockedFields,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import { formatWeekdayDate } from "@/lib/format";
import { isPastDueDate, saleDueDate } from "@/lib/sale-window";
import type { AuctionSale } from "@/lib/types";
import { localDateKeyOrNull } from "@/lib/paris-time";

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

/** Ce que l'agenda affiche d'une page de résultats ; la fiche suit le même ordre (`agendaSales`). */
export type SalesAgenda = {
  groups: SalesAgendaGroup[];
  /** Un jour de la page peut continuer sur une autre page : le compte le dit (« sur cette page »). */
  paged: boolean;
};

/**
 * Les ventes d'une page de résultats regroupées pour l'agenda : jour après jour (à Paris), dans
 * l'ordre des jours quel que soit l'ordre reçu ; chaque jour garde l'ordre des ventes reçues.
 *
 * - Date retenue par la relecture IA : même règle que la ligne (`saleBlockedFields`, comme
 *   `listingRowFacts`) ; la vente va dans « Date à confirmer », que la ligne affiche.
 * - Jour passé par rapport à `today` (jour de Paris de la page, le même au rendu serveur et à
 *   l'hydratation) : groupe « Date de vente passée », en tête ; la ligne dit « Vente passée » sans
 *   donner la date, le titre ne la donne pas non plus. Une clôture est passée dès son heure, une vente
 *   d'outre-mer à la fin du jour de son lieu.
 * - `paged` : la page n'est pas la première, le total dépasse une page, ou le total n'est pas encore
 *   connu et la page est pleine.
 */
export function salesAgenda(
  sales: readonly AuctionSale[],
  review: {
    aiReviewBySaleId?: Readonly<Record<string, readonly AiReviewProjectionReadModel[]>>;
    aiReviewStatus: AiReviewRequestStatus;
  },
  page: {
    today: string;
    page: number;
    pageSize: number;
    /** Ventes lues pour cette page (avant les filtres posés dans le navigateur). */
    pageLength: number;
    totalCount?: number | null;
  },
): SalesAgenda {
  const past: AuctionSale[] = [];
  const undated: AuctionSale[] = [];
  const days = new Map<string, AuctionSale[]>();
  for (const sale of sales) {
    const dateBlocked = saleBlockedFields({
      aiReviewProjections: review.aiReviewBySaleId?.[sale.id],
      aiReviewStatus: review.aiReviewStatus,
    }).date;
    const due = saleDueDate(sale);
    const day = dateBlocked ? null : localDateKeyOrNull(due.date, due.timeZone);
    if (day == null) undated.push(sale);
    else if (
      (!due.timeZone && day < page.today) ||
      ((due.closing || due.timeZone) && isPastDueDate(due))
    )
      past.push(sale);
    else days.set(day, [...(days.get(day) ?? []), sale]);
  }
  return {
    groups: [
      ...(past.length
        ? [{ key: "past", day: null, label: "Date de vente passée", sales: past }]
        : []),
      ...[...days.keys()]
        .sort()
        .map((day) => ({ key: day, day, label: formatWeekdayDate(day), sales: days.get(day)! })),
      ...(undated.length
        ? [{ key: "undated", day: null, label: "Date à confirmer", sales: undated }]
        : []),
    ],
    paged:
      page.page > 1 ||
      (page.totalCount == null
        ? page.pageLength >= page.pageSize
        : page.totalCount > page.pageSize),
  };
}

/** Les ventes de l'agenda dans l'ordre où il les affiche. */
export function agendaSales(agenda: SalesAgenda): AuctionSale[] {
  return agenda.groups.flatMap((group) => group.sales);
}

/** Le nombre de ventes d'un groupe, après son titre : « 1 vente », « 3 ventes sur cette page ». */
export function agendaGroupCount(count: number, paged: boolean): string {
  const sales = `${count.toLocaleString("fr-FR")} vente${count > 1 ? "s" : ""}`;
  return paged ? `${sales} sur cette page` : sales;
}
