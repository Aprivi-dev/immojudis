import { isPastLocalDay } from "@/lib/paris-time";
import { POSTPONED_SALE_LABEL, postponedSaleLabel } from "@/lib/postponed-sale";
import { saleTimeZone } from "@/lib/sale-timezone";
import { saleAppliedSchedule, saleDateIsStale, saleSession, saleWindow } from "@/lib/sale-window";
import type { AuctionSale, SaleVenueType } from "@/lib/types";

export const CANCELLED_SALE_LABEL = "Vente annulée";
export const PASSED_SALE_LABEL = "Date de vente passée · résultat à confirmer";

/**
 * Une vente ouverte aux offres finit à l'heure de sa clôture ; une audience au tribunal, avec son jour,
 * comme dans « Mon planning » : l'heure de fin publiée n'est qu'un créneau.
 */
function saleHasElapsed(sale: AuctionSale, now: Date): boolean {
  const timeZone = saleTimeZone(sale);
  const closesAt = saleAppliedSchedule(sale)?.closes_at;
  if (closesAt && sale.sale_venue_type !== "tribunal") return now.getTime() >= Date.parse(closesAt);
  return isPastLocalDay(sale.sale_date ?? closesAt, timeZone, now);
}

/** Le libellé d'une vente annulée, reportée ou passée ; `null` pour une vente à venir ou en cours. */
export function saleOverStatus(sale: AuctionSale, now = new Date()): string | null {
  if (["cancelled", "canceled"].includes(sale.status ?? "")) return CANCELLED_SALE_LABEL;
  if (sale.status === "postponed") {
    // Une nouvelle date encore valable se dit même après l'ouverture des offres : lue à sa propre heure.
    const newDate = sale.postponed_new_date;
    return newDate && !saleDateIsStale(sale, now)
      ? postponedSaleLabel(newDate, saleTimeZone(sale), new Date(newDate))
      : POSTPONED_SALE_LABEL;
  }
  if (sale.status === "past" || saleHasElapsed(sale, now))
    return sale.adjudication_price_eur != null
      ? "Date de vente passée · résultat renseigné"
      : PASSED_SALE_LABEL;
  return null;
}

/** Ce que la fiche dit d'une vente reportée, annulée ou passée, en tête et dans le bloc du plafond. */
export type SaleOverNotice = {
  /** « Vente reportée au 12 mars 2027 », « Vente annulée »… (`saleOverStatus`). */
  status: string;
  text: string;
  /** Annulée ou passée : plus rien à préparer. Une vente reportée garde son plafond. */
  closed: boolean;
  /** Dans la case du plafond : à la place du montant (`closed`), sinon à sa suite ; `null` : rien. */
  ceilingNote: string | null;
};

export function saleOverNotice(
  sale: AuctionSale,
  {
    ceiling,
    now,
  }: {
    /** Le lecteur a le calcul du plafond de cette vente. */
    ceiling: boolean;
    now?: Date;
  },
): SaleOverNotice | null {
  const status = saleOverStatus(sale, now);
  if (!status) return null;
  if (sale.status === "postponed") {
    const newDayKnown = !saleDateIsStale(sale, now);
    const use = newDayKnown ? "pour cette date" : "d’ici là";
    return {
      status,
      text: `${
        newDayKnown
          ? "Faites confirmer la nouvelle date par l’organisateur."
          : "L’ancienne date ne vaut plus. Faites confirmer la nouvelle par l’organisateur."
      }${ceiling ? ` Le calcul du plafond reste utile ${use}.` : ""}`,
      closed: false,
      ceilingNote: newDayKnown ? null : "date de vente à confirmer",
    };
  }
  const cancelled = status === CANCELLED_SALE_LABEL;
  return {
    status,
    text: `Il n’y a ${cancelled ? "rien" : "plus rien"} à préparer pour cette vente.`,
    closed: true,
    ceilingNote: `Rien à préparer : ${cancelled ? "vente annulée" : "date de vente passée"}`,
  };
}

/**
 * Le même avis pour un visiteur sans compte. Hors du tribunal, une date passée peut n'être que l'ouverture :
 * l'avis ne dit rien tant que la base ne sert pas le calendrier des offres (avant la migration
 * 20270104234800, ou vente gardée en cache), ni si un créneau servi, même écarté, n'est pas fini.
 */
export function publicSaleOverNotice(
  sale: AuctionSale,
  venueType: SaleVenueType,
  now = new Date(),
): SaleOverNotice | null {
  const notice = saleOverNotice(sale, { ceiling: false, now });
  const scheduleServed = "sale_window" in (sale.sale_procedure ?? {});
  const mayBeOpen =
    !scheduleServed ||
    [saleWindow(sale), saleSession(sale)].some(
      (slot) => slot && Date.parse(slot.closes_at) > now.getTime(),
    );
  return notice?.status === PASSED_SALE_LABEL && venueType !== "tribunal" && mayBeOpen
    ? null
    : notice;
}
