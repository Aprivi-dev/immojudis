/**
 * Un favori que le catalogue ne publie plus, et dont on peut dire ce qui s'est passé : l'annonce elle-même
 * dit la vente annulée ou retirée, ou elle a disparu de sa source. Les valeurs sont celles que la fiche
 * montrait ; un champ que la relecture retient est vide.
 */
export type WithdrawnSale = {
  saleId: string;
  /** Titre de la fiche (`saleHeading`). */
  heading: string;
  propertyType: string | null;
  city: string | null;
  startingPriceEur: number | null;
  saleDate: string | null;
  /** Fuseau du lieu ; absent à l'heure de Paris. */
  timeZone?: string;
  outcome: "cancelled" | "withdrawn" | "source_absence";
};
