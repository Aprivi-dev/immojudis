import {
  AI_REVIEW_ENERGY_FIELD_KEYS,
  NOTHING_BLOCKED,
  getAiReviewFieldResult,
  saleBlockedFields,
  type AiReviewFieldKey,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
  type SaleBlockedFields,
} from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";

/** Champs retenus d'une vente de la recherche : ceux d'un titre, plus l'occupation et les pièces. */
export type SearchBlockedFields = SaleBlockedFields & { occupancy: boolean; rooms: boolean };

/** Vente de la recherche et les champs que la relecture IA en retient. */
export type SearchReviewedSale = AuctionSale & { blocked: SearchBlockedFields };

/**
 * Vente de la recherche (cartes et lignes de la liste, bulle de la carte) vidée de ce que la relecture
 * IA retient, avec les champs retenus (`blocked`) : rien ne s'affiche ni ne se déduit d'un champ
 * retenu (le titre stocké « Studio… » ne fait pas présumer une surface quand le type est retenu, une
 * surface retenue n'est pas remplacée par une surface présumée). Pour les champs que la liste et la
 * bulle lisent, même règle que la copie de la fiche (`saleForAiReviewDisplay`), vérifiée par
 * `reviewed-sale.test.ts`. Elle vide en plus les coordonnées et les blocs de la source ; la fiche, des
 * champs que la recherche ne lit pas (visites, prix d'adjudication, conflits de sources). La copie de
 * la fiche n'est pas réutilisée ici : elle alourdit le JavaScript client (mesuré le 18/12/2026 :
 * +4 287 octets au total).
 */
export function saleForSearchReview(
  sale: AuctionSale,
  projections: readonly AiReviewProjectionReadModel[] | null | undefined,
  requestStatus: AiReviewRequestStatus,
): SearchReviewedSale {
  // Sans relecture (aperçu public, offre Découverte), rien n'est vidé. Pour un compte, même règle que la
  // fiche : un champ n'est vidé que si la relecture renvoie sa ligne ; relecture en attente ou en
  // échec, rien n'est vidé (la vente retenue est mise en quarantaine côté serveur).
  if (requestStatus === "disabled") {
    return { ...sale, blocked: { ...NOTHING_BLOCKED, occupancy: false, rooms: false } };
  }

  const review = (fieldKey: AiReviewFieldKey) =>
    getAiReviewFieldResult(projections, fieldKey, requestStatus).blocked;
  const blocked: SearchBlockedFields = {
    ...saleBlockedFields({ aiReviewProjections: projections, aiReviewStatus: requestStatus }),
    occupancy: review("property.occupancy_status"),
    rooms: review("property.rooms_count"),
  };
  const { type: typeBlocked, city: cityBlocked, date: dateBlocked, price: priceBlocked } = blocked;
  const surfaceBlocked = blocked.surface != null;
  const { occupancy: occupancyBlocked, rooms: roomsBlocked } = blocked;
  const parkingBlocked = review("property.parking_count");
  const energyBlocked = AI_REVIEW_ENERGY_FIELD_KEYS.some(review);

  return {
    ...sale,
    blocked,
    // Le titre stocké peut redire le type ou la commune : comme sur la fiche, rien ne s'en déduit.
    ...(typeBlocked || cityBlocked ? { title: null } : {}),
    property_type: typeBlocked ? null : sale.property_type,
    city: cityBlocked ? null : sale.city,
    department: cityBlocked ? null : sale.department,
    postal_code: cityBlocked ? null : sale.postal_code,
    address: cityBlocked ? null : sale.address,
    tribunal_city: cityBlocked ? null : sale.tribunal_city,
    latitude: cityBlocked ? null : sale.latitude,
    longitude: cityBlocked ? null : sale.longitude,
    sale_date: dateBlocked ? null : sale.sale_date,
    ...(dateBlocked ? { postponed_new_date: null } : {}),
    // La clôture (`saleClosesAt`) est une date de la vente : retenue avec elle.
    ...(dateBlocked && sale.sale_procedure
      ? { sale_procedure: { ...sale.sale_procedure, sale_window: null, sale_session: null } }
      : {}),
    starting_price_eur: priceBlocked ? null : sale.starting_price_eur,
    occupancy_status: occupancyBlocked ? null : sale.occupancy_status,
    rooms_count: roomsBlocked ? null : sale.rooms_count,
    bedrooms_count: roomsBlocked ? null : sale.bedrooms_count,
    parking_count: parkingBlocked ? null : sale.parking_count,
    ...(surfaceBlocked
      ? {
          surface_withheld: true,
          habitable_surface_m2: null,
          carrez_surface_m2: null,
          land_surface_m2: null,
          app_surface_m2: null,
          app_surface_kind: null,
          surface_scope: null,
          surface_source: null,
          surface_confidence: null,
          surface_evidence: null,
        }
      : {}),
    ...(energyBlocked
      ? {
          source_blocks: null,
          source_blocks_by_source: null,
          documents_rich: null,
        }
      : {}),
  };
}
