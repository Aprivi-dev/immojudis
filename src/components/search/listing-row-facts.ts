import {
  AI_REVIEW_SURFACE_FIELD_KEYS,
  firstBlockedAiReviewField,
  getAiReviewFieldResult,
  type AiReviewFieldKey,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import { stateListingStatus } from "@/lib/property-characteristics";
import { displayCityName, withDisplayCity } from "@/lib/search/city-name";
import { getSaleProcedure, type SaleProcedurePresentation } from "@/lib/sale-procedure";
import { getDisplaySurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";
import {
  PAST_SALE_LABEL,
  cardTypeLabel,
  departmentCode,
  departmentLabel,
  listingDateLabel,
  listingLinkLabel,
  listingPricePerM2,
  listingPriceText,
  listingShortDateLabel,
  listingTitle,
  stateSaleWithoutPrice,
} from "./listing-text";

/**
 * Faits d'une annonce tenue sur une ligne : ceux du tableau (écran large) et de la liste dense
 * (mobile), lus ici une seule fois pour que les deux vues compactes ne divergent pas. Les règles
 * restent celles de la carte (`listing-text.ts`) : rien de plus que ce qu'elle montre au même
 * visiteur, et un champ bloqué par la relecture IA reste bloqué.
 */
export type ListingRowFacts = {
  /** Titre de l'annonce (`listingTitle`), base du nom accessible. */
  title: string;
  /** Nom accessible du lien de la ligne (`listingLinkLabel`). */
  linkLabel: string;
  typeLabel: string;
  /** « 60 m² », ou « Surface n.c. » quand elle manque. */
  surfaceText: string;
  /** Commune mise en forme ; `null` sans commune (« Localisation à préciser »). */
  city: string | null;
  /** « Département 33 » ; jamais quand la commune est en cours de vérification (règle de la carte). */
  departmentLine: string | null;
  /** « 33 » : le code seul, mêmes conditions que `departmentLine`. */
  departmentCode: string | null;
  priceText: string;
  /** « Mise à prix » au tribunal, « Prix publié » ailleurs, rien quand aucun prix n'est publié. */
  priceLabel: string | null;
  /** Prix au m² de la mise à prix (`listingPricePerM2`), jamais quand le prix est bloqué. */
  pricePerM2: number | null;
  /** « 20 octobre 2099 », « Vente passée », « Date à confirmer » ou l'état d'une cession de l'État. */
  dateText: string;
  /** La même date, courte (« 20 oct. 2099 ») ; `null` quand il n'y a pas de jour à montrer. */
  shortDate: string | null;
  procedure: SaleProcedurePresentation;
  /** Champs que la relecture IA bloque : chacun s'affiche par `AiReviewField`. */
  blocked: {
    type: boolean;
    city: boolean;
    /** Premier champ de surface bloqué, ou `null`. */
    surface: AiReviewFieldKey | null;
    price: boolean;
    date: boolean;
  };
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
  options: {
    locked: boolean;
    aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
    aiReviewStatus: AiReviewRequestStatus;
    pepite: boolean;
    pepiteFloodExposed: boolean;
  },
): ListingRowFacts {
  const { locked, aiReviewProjections, aiReviewStatus } = options;
  const isBlocked = (fieldKey: AiReviewFieldKey) =>
    getAiReviewFieldResult(aiReviewProjections, fieldKey, aiReviewStatus).blocked;
  const blocked = {
    type: isBlocked("property.property_type"),
    city: isBlocked("property.city"),
    surface: firstBlockedAiReviewField(
      aiReviewProjections,
      AI_REVIEW_SURFACE_FIELD_KEYS,
      aiReviewStatus,
    ),
    price: isBlocked("sale.starting_price_eur"),
    date: isBlocked("sale.sale_date"),
  };
  // Nom de la commune mis en forme pour l'affichage (« Aix-en-Provence », jamais « Aix-En-Provence »).
  const title = listingTitle(withDisplayCity(sale), {
    locked,
    aiReviewProjections,
    aiReviewStatus,
  });
  const displaySurface = getDisplaySurface(sale);
  const procedure = getSaleProcedure(sale);
  // Cession de l'État en ligne sans échéance publiée : « Procédure à venir » plutôt que « Date à confirmer ».
  const stateListing = stateListingStatus(sale);
  const dateText = stateListing ? stateListing.label : listingDateLabel(sale);
  const saleTime = sale.sale_date ? new Date(sale.sale_date).getTime() : Number.NaN;
  const hasDay = !stateListing && dateText !== PAST_SALE_LABEL && Number.isFinite(saleTime);
  return {
    title,
    linkLabel: listingLinkLabel(sale, title, {
      price: blocked.price,
      date: blocked.date,
      pepite: options.pepite,
      floodExposed: options.pepiteFloodExposed,
    }),
    typeLabel: cardTypeLabel(sale.property_type),
    surfaceText: displaySurface.value != null ? displaySurface.label : "Surface n.c.",
    city: sale.city?.trim() ? displayCityName(sale.city) : null,
    departmentLine: blocked.city ? null : departmentLabel(sale.department),
    departmentCode: blocked.city ? null : departmentCode(sale.department),
    priceText: listingPriceText(sale),
    priceLabel: stateSaleWithoutPrice(sale)
      ? null
      : procedure.venueType === "tribunal"
        ? "Mise à prix"
        : "Prix publié",
    // Un prix en cours de vérification ne se lit pas non plus par son prix au m².
    pricePerM2: blocked.price ? null : listingPricePerM2(sale, blocked.surface !== null),
    dateText,
    shortDate: hasDay ? listingShortDateLabel(sale) : null,
    procedure,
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
