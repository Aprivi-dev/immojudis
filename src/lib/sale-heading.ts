import {
  AI_REVIEW_SURFACE_FIELD_KEYS,
  firstBlockedAiReviewField,
  getAiReviewFieldResult,
  type AiReviewFieldKey,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import { withDisplayCity } from "@/lib/search/city-name";
import { saleShortHeading } from "@/lib/seo";
import type { AuctionSale } from "@/lib/types";

/**
 * Titre affiché d'une vente, le même partout dans l'interface : cartes et lignes de la recherche,
 * bulle de la carte, « Mon planning », fiche (titre, photos, partage) et dossier de travail exporté.
 * Jamais le titre stocké (`sale.title`) : fabriqué par le pipeline ou repris de la source, il peut
 * redire un champ que la relecture IA retient (type, surface) ou ce que l'offre réserve (occupation,
 * adresse).
 */

/** Relecture IA d'une vente, telle que l'interface la reçoit. */
export type SaleReview = {
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
};

/** Champs d'une vente que la relecture IA retient : aucun texte affiché ne les reprend. */
export type SaleBlockedFields = {
  type: boolean;
  city: boolean;
  /** Premier champ de surface retenu (celui dont `AiReviewField` dit la source), ou `null`. */
  surface: AiReviewFieldKey | null;
  price: boolean;
  date: boolean;
};

const NOTHING_BLOCKED: SaleBlockedFields = {
  type: false,
  city: false,
  surface: null,
  price: false,
  date: false,
};

export function saleBlockedFields({
  aiReviewProjections,
  aiReviewStatus,
}: SaleReview): SaleBlockedFields {
  const blocked = (fieldKey: AiReviewFieldKey) =>
    getAiReviewFieldResult(aiReviewProjections, fieldKey, aiReviewStatus).blocked;
  return {
    type: blocked("property.property_type"),
    city: blocked("property.city"),
    surface: firstBlockedAiReviewField(
      aiReviewProjections,
      AI_REVIEW_SURFACE_FIELD_KEYS,
      aiReviewStatus,
    ),
    price: blocked("sale.starting_price_eur"),
    date: blocked("sale.sale_date"),
  };
}

/**
 * Titre court (« Appartement de 39 m² à Beure ») et ce qui le compose : une surface ou une commune
 * retenue n'y entre pas, un type retenu devient « Type de bien à confirmer ». Sans champ retenu
 * (vente sans relecture, ou déjà vidée de ses champs retenus), le titre court de la vente.
 */
export function saleHeading(
  sale: AuctionSale,
  blocked: Pick<SaleBlockedFields, "type" | "city" | "surface"> = NOTHING_BLOCKED,
): { text: string; city: string | null; typeBlocked: boolean } {
  const shown = withDisplayCity(sale);
  const city = blocked.city ? null : shown.city?.trim() || null;
  const text = blocked.type
    ? `Type de bien à confirmer${city ? ` à ${city}` : ""}`
    : saleShortHeading({
        ...shown,
        city,
        app_surface_m2: blocked.surface ? null : sale.app_surface_m2,
      });
  return { text, city, typeBlocked: blocked.type };
}
