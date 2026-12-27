import { CANCELLED_SALE_LABEL, saleOverStatus } from "@/lib/listing-evidence";
import { postponedNewDay } from "@/lib/postponed-sale";
import { saleTimeZone } from "@/lib/sale-timezone";
import type { AuctionSale } from "@/lib/types";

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
  }: {
    /** Le lecteur a le calcul du plafond de cette vente. */
    ceiling: boolean;
  },
): SaleOverNotice | null {
  const status = saleOverStatus(sale);
  if (!status) return null;
  if (sale.status === "postponed") {
    const newDayKnown = postponedNewDay(sale.postponed_new_date, saleTimeZone(sale)) != null;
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
