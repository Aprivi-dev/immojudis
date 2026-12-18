import type { SaleBlockedFields } from "@/lib/ai-review-guard";
import { saleCityName } from "@/lib/search/city-name";
import { shortHeadingText } from "@/lib/seo";
import type { AuctionSale } from "@/lib/types";

/**
 * Titre affiché d'une vente : cartes et lignes de la recherche, bulle de la carte, « Mon planning »,
 * « Mes ventes débloquées », fiche publique et fiche complète (titre, fil d'Ariane, photos,
 * partage), dossier de travail exporté ; et les titres que `seo.ts` en tire. Jamais le titre stocké
 * (`sale.title`) : fabriqué par le pipeline ou repris de la source, il peut redire un champ que la
 * relecture IA retient (type, surface) ou ce que l'offre réserve (occupation, adresse).
 *
 * Les champs retenus sont ceux de la relecture (`saleBlockedFields`), partout. La fiche y ajoute un
 * type de bien contredit par le titre de la source (`propertyTypeToConfirm`) : elle seule lit les
 * blocs de la source, que les lignes de la liste et de la carte ne portent pas.
 */

/**
 * Titre court et ce qui le compose, sans les champs retenus : une surface ou une commune retenue n'y
 * entre pas, un type retenu devient « Type de bien à confirmer ». Une vente hors relecture passe
 * `NOTHING_BLOCKED`.
 */
export function saleHeading(
  sale: Pick<AuctionSale, "property_type" | "app_surface_m2" | "city">,
  blocked: Pick<SaleBlockedFields, "type" | "city" | "surface">,
): { text: string; city: string | null } {
  const city = blocked.city ? null : saleCityName(sale.city);
  const text = blocked.type
    ? `Type de bien à confirmer${city ? ` à ${city}` : ""}`
    : shortHeadingText(
        {
          property_type: sale.property_type,
          app_surface_m2: blocked.surface ? null : sale.app_surface_m2,
        },
        city,
      );
  return { text, city };
}
