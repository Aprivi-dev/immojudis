/**
 * Un favori dont la vente a quitté le catalogue parce que sa date est passée, et que la base garde
 * encore (report, dates en désaccord, vente en ligne sans fin connue). Il n'occupe aucune place.
 */
export type KeptFavoriteSale = {
  saleId: string;
  /** Reportée : sa date est l'ancienne, elle ne s'affiche pas. */
  postponed: boolean;
  city: string | null;
  department: string | null;
  propertyType: string | null;
  surfaceM2: number | null;
  tribunalName: string | null;
  startingPriceEur: number | null;
  saleDate: string;
  lawyerName: string | null;
  bidCeilingEur: number | null;
};
