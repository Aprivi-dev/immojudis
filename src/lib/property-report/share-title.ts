import "server-only";
import { WITHDRAWN_FROM_CATALOGUE_LABEL } from "@/lib/catalogue-withdrawn-label";
import { formatDate } from "@/lib/format/dates";
import { formatSurface } from "@/lib/format/numbers";
import { seoPropertyLabel } from "@/lib/seo";

/**
 * Titre d'un lien quand les faits des ventes n'ont pas pu être lus : on ne sait pas si la vente est
 * encore publiée, donc rien n'en est dit.
 */
export const SHARE_TITLE_UNAVAILABLE = "Titre indisponible";

/** Faits publics de la vente qui nomment un lien de partage. */
export type ShareTitleSale = {
  propertyType: string | null;
  /** Surface relevée au catalogue (jamais celle saisie par le compte) ; `null` : inconnue. */
  surfaceM2: number | null;
  city: string | null;
  saleDate: string | null;
};

/**
 * Titre d'un rapport partagé, sur la page publique du lien comme dans « Mes liens de partage » :
 * « Appartement de 42 m² à Paris – vente du 20 janvier 2027 ». Il vient des faits publics de la
 * vente, jamais du titre libre du rapport ; la surface, quand elle est connue, distingue deux lots
 * d'une même audience. `null` : la vente n'est plus lisible.
 */
export function shareTitle(sale: ShareTitleSale | null): string {
  if (!sale) return WITHDRAWN_FROM_CATALOGUE_LABEL;
  const city = sale.city?.replace(/\s+/g, " ").trim();
  const date = formatDate(sale.saleDate, null);
  const surfaceM2 = Number.isFinite(sale.surfaceM2) ? Math.round(sale.surfaceM2 ?? 0) : 0;
  return [
    seoPropertyLabel(sale.propertyType),
    surfaceM2 > 0 ? ` de ${formatSurface(surfaceM2)}` : "",
    city ? ` à ${city}` : "",
    date ? ` – vente du ${date}` : "",
  ].join("");
}
