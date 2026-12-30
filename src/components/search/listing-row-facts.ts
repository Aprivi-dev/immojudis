import {
  saleBlockedFields,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
  type SaleBlockedFields,
  type SaleReview,
} from "@/lib/ai-review-guard";
import { departmentCode } from "@/lib/department-code";
import { stateListingStatus } from "@/lib/property-characteristics";
import { saleCityName } from "@/lib/search/city-name";
import { saleForSearchReview } from "@/lib/search/reviewed-sale";
import { getSaleProcedure, type SaleProcedurePresentation } from "@/lib/sale-procedure";
import { getDisplaySurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";
import {
  cardTypeLabel,
  listingDate,
  listingDepartmentLine,
  listingLinkLabel,
  listingPricePerM2,
  listingPriceText,
  stateSaleWithoutPrice,
} from "./listing-text";

/**
 * Faits d'une annonce tenue sur une ligne : ceux du tableau (écran large) et de la liste dense
 * (mobile), lus ici une seule fois pour que les deux vues compactes ne divergent pas. Les règles
 * restent celles de la carte (`listing-text.ts`) : rien de plus que ce qu'elle montre au même
 * visiteur, et un champ bloqué par la relecture IA reste bloqué.
 */
export type ListingRowFacts = {
  linkLabel: string;
  typeLabel: string;
  /** « 60 m² », ou « Surface non précisée » quand elle manque. */
  surfaceText: string;
  /** Commune mise en forme ; `null` sans commune. */
  city: string | null;
  /**
   * Le lieu, règle de la carte : la commune, sinon son département (« Gironde (33) »), sinon
   * « Localisation à préciser ». Une commune en cours de vérification ne laisse pas son département.
   */
  place: string;
  /** Sous la commune, son département (« Gironde (33) ») ; `null` quand `place` le dit déjà. */
  departmentLine: string | null;
  /** Le lieu sur une seule ligne courte : « Bordeaux (33) », sinon `place`. */
  placeLine: string;
  priceText: string;
  /** « Mise à prix » au tribunal, « Prix publié » ailleurs, rien quand aucun prix n'est publié. */
  priceLabel: string | null;
  /** Prix au m² de la mise à prix (`listingPricePerM2`). */
  pricePerM2: number | null;
  /** « 20 octobre 2099 », « Vente passée », « Date à confirmer » ou l'état d'une cession de l'État. */
  dateText: string;
  /** La même date, courte (« 20 oct. 2099 ») ; `null` quand il n'y a pas de jour à montrer. */
  shortDate: string | null;
  /** `dateText` dit « Vente passée ». */
  past: boolean;
  /** Voir `ListingDate` ; faux quand la relecture retient la date. */
  closing: boolean;
  procedure: SaleProcedurePresentation;
  /** La vente sans ce que la relecture retient : pour la pastille d'échéance. */
  reviewed: AuctionSale;
  /** Champs que la relecture IA bloque : chacun s'affiche par `AiReviewField`. */
  blocked: SaleBlockedFields;
  /** Propriétés communes des `AiReviewField` de la ligne. */
  review: {
    projections: readonly AiReviewProjectionReadModel[] | null | undefined;
    reviewStatus: AiReviewRequestStatus;
    sourceName: string | null | undefined;
    sourceUrl: string | null | undefined;
    showSourceLink: false;
  };
};

export function listingRowFacts(
  sale: AuctionSale,
  options: SaleReview & { pepite: boolean; pepiteFloodExposed: boolean },
): ListingRowFacts {
  const { aiReviewProjections, aiReviewStatus } = options;
  const blocked = saleBlockedFields(options);
  const city = saleCityName(sale.city);
  const shownCity = blocked.city ? null : city;
  const department = listingDepartmentLine(sale, options);
  const place = shownCity ?? department ?? "Localisation à préciser";
  const code = departmentCode(sale.department);
  const reviewed = saleForSearchReview(sale, aiReviewProjections, aiReviewStatus);
  const displaySurface = getDisplaySurface(reviewed);
  const procedure = getSaleProcedure(sale);
  // Cession de l'État en ligne sans échéance publiée : « Procédure à venir » plutôt que « Date à confirmer ».
  const stateListing = stateListingStatus(sale);
  const date = stateListing
    ? { text: stateListing.label, shortDay: null, past: false, closing: false }
    : listingDate(sale);
  return {
    linkLabel: listingLinkLabel(sale, options),
    typeLabel: cardTypeLabel(sale.property_type),
    surfaceText: displaySurface.value != null ? displaySurface.label : "Surface non précisée",
    city,
    place,
    departmentLine: shownCity ? department : null,
    placeLine: shownCity && code ? `${shownCity} (${code})` : place,
    priceText: listingPriceText(sale),
    priceLabel: stateSaleWithoutPrice(sale)
      ? null
      : procedure.venueType === "tribunal"
        ? "Mise à prix"
        : "Prix publié",
    pricePerM2: listingPricePerM2(sale, options),
    dateText: date.text,
    shortDate: date.shortDay,
    past: date.past,
    closing: date.closing && !blocked.date,
    procedure,
    reviewed,
    blocked,
    review: {
      projections: aiReviewProjections,
      reviewStatus: aiReviewStatus,
      sourceName: sale.source_name,
      sourceUrl: sale.source_url,
      showSourceLink: false,
    },
  };
}
