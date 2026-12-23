import { isInFrance } from "@/lib/france-bounds";
import { formatPrice } from "@/lib/format";
import { hasCoordinates } from "@/lib/search/search-filters";
import type { AuctionSale } from "@/lib/types";

/**
 * Seules les propriétés lues par les couches de la carte (`map-sales-layers.ts`) et par la lecture
 * de la vente cliquée (`saleId`) : la fenêtre prend tout le reste dans la ligne de vente.
 */
type MapboxSaleFeatureProperties = {
  saleId: string;
  priceLabel: string;
  /** 1 : pépite publiable (anneau et glyphe sur la carte) ; 0 sinon. Numérique : `clusterProperties` l'additionne. */
  pepite: 0 | 1;
  /** 1 : centre de commune ou point douteux, dessiné en pointillé (voir `isApproximatePosition`) ; 0 sinon. */
  approx: 0 | 1;
  /** Nombre de ventes tracées aux mêmes coordonnées (affichées) que celle-ci, elle comprise. */
  stackSize: number;
  /**
   * Rang dans cette pile : seule la vente de rang 0 est dessinée (disque, prix, pastille du nombre).
   * Les pépites passent d'abord, pour que l'anneau doré reste visible ; puis l'ordre reçu.
   */
  stackRank: number;
};

type MapboxSaleFeature = {
  type: "Feature";
  geometry: {
    type: "Point";
    coordinates: [number, number];
  };
  properties: MapboxSaleFeatureProperties;
};

export type MapboxSaleFeatureCollection = {
  type: "FeatureCollection";
  features: MapboxSaleFeature[];
};

/** Signalement du pipeline : la source place la vente à plus de 12 km du centre de sa commune. */
const UNVERIFIED_SOURCE_COORDINATES_FLAG = "unverified_source_coordinates";

/** Précisions vérifiées par le pipeline (`app_private.sale_location_precision`), hors centre de commune. */
const VERIFIED_POSITION_PRECISIONS: readonly string[] = ["address", "parcel", "street"];

function normalizedPrecision(sale: Partial<Pick<AuctionSale, "location_precision">>): string {
  return typeof sale.location_precision === "string"
    ? sale.location_precision.trim().toLowerCase()
    : "";
}

/**
 * Vrai si la précision de la position est nulle ou inconnue (`null`, valeur non reconnue) : rien ne
 * dit que le point est celui du bien. Le contrôle d'inondation la classe aussi « approximative »
 * (`classifyFloodPosition`). Une colonne non lue (`undefined` : lignes de recherche et d'aperçu, qui
 * n'exposent pas `location_precision`) n'affirme rien : ni pointillé ni mention.
 */
export function isUnverifiedPrecision(
  sale: Partial<Pick<AuctionSale, "location_precision">>,
): boolean {
  if (sale.location_precision === undefined) return false;
  const precision = normalizedPrecision(sale);
  return precision !== "municipality" && !VERIFIED_POSITION_PRECISIONS.includes(precision);
}

/**
 * Vrai si le point n'est pas une adresse : centre de la commune (précision `municipality`),
 * précision nulle ou inconnue (`isUnverifiedPrecision`) ou coordonnées de la source non
 * vérifiées. La carte le dessine en pointillé plutôt que comme une adresse. Seule une précision
 * d'adresse, de parcelle ou de rue, sans signalement, est dessinée en trait plein.
 */
export function isApproximatePosition(
  sale: Pick<AuctionSale, "quality_flags"> & Partial<Pick<AuctionSale, "location_precision">>,
): boolean {
  if (isMunicipalityCenter(sale) || isUnverifiedPrecision(sale)) return true;
  return (
    Array.isArray(sale.quality_flags) &&
    sale.quality_flags.includes(UNVERIFIED_SOURCE_COORDINATES_FLAG)
  );
}

/** Vrai si le point est celui du centre de la commune (texte de la fenêtre de la carte). */
export function isMunicipalityCenter(sale: Partial<Pick<AuctionSale, "location_precision">>) {
  return normalizedPrecision(sale) === "municipality";
}

/**
 * `AuctionSale.pepite` marque les pépites (liste publique, lue une fois par page de résultats). Jamais un
 * montant : la carte ne reçoit que ce drapeau. Les piles (`stackSize`, `stackRank`) se calculent sur
 * les coordonnées reçues, celles que la carte affiche : jamais sur une position plus précise.
 */
export function buildMapboxSaleFeatureCollection(
  sales: AuctionSale[],
): MapboxSaleFeatureCollection {
  // Comme la fiche (`listingCoordinates`) : un point (0, 0), inversé ou hors de France n'est pas tracé.
  const mapped = sales.filter(hasMapPosition);
  const stacks = new Map<string, typeof mapped>();
  for (const sale of mapped) {
    const key = positionKey([sale.longitude, sale.latitude]);
    const stack = stacks.get(key);
    if (stack) stack.push(sale);
    else stacks.set(key, [sale]);
  }
  const ranks = new Map<AuctionSale, { stackSize: number; stackRank: number }>();
  for (const stack of stacks.values()) {
    const ordered = [
      ...stack.filter((sale) => sale.pepite === true),
      ...stack.filter((sale) => sale.pepite !== true),
    ];
    ordered.forEach((sale, stackRank) => ranks.set(sale, { stackSize: stack.length, stackRank }));
  }
  return {
    type: "FeatureCollection",
    features: mapped.map((sale) => ({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [sale.longitude, sale.latitude],
      },
      properties: {
        saleId: sale.id,
        priceLabel: formatMapboxMarkerPrice(sale.starting_price_eur),
        pepite: sale.pepite === true ? 1 : 0,
        approx: isApproximatePosition(sale) ? 1 : 0,
        ...ranks.get(sale)!,
      },
    })),
  };
}

/**
 * Ventes tracées aux mêmes points que `saleIds` (le point cliqué peut cacher une pile), groupées par
 * position : chaque pile dans l'ordre de `saleIds`, ses ventes par rang, sans doublon.
 */
export function saleIdsByPosition(
  collection: MapboxSaleFeatureCollection,
  saleIds: readonly string[],
): string[][] {
  const keyBySaleId = new Map(
    collection.features.map((feature) => [
      feature.properties.saleId,
      positionKey(feature.geometry.coordinates),
    ]),
  );
  const keys = new Set(saleIds.flatMap((saleId) => keyBySaleId.get(saleId) ?? []));
  return [...keys].map((key) =>
    collection.features
      .filter((feature) => positionKey(feature.geometry.coordinates) === key)
      .sort((a, b) => a.properties.stackRank - b.properties.stackRank)
      .map((feature) => feature.properties.saleId),
  );
}

function positionKey([longitude, latitude]: readonly [number, number]): string {
  return `${longitude},${latitude}`;
}

function hasMapPosition(
  sale: AuctionSale,
): sale is AuctionSale & { latitude: number; longitude: number } {
  return hasCoordinates(sale) && isInFrance(sale.latitude, sale.longitude);
}

export function formatMapboxMarkerPrice(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value) || value <= 0) return "Prix";
  if (Math.abs(value) >= 1_000_000) {
    return `${new Intl.NumberFormat("fr-FR", {
      maximumFractionDigits: Math.abs(value) >= 10_000_000 ? 0 : 1,
    }).format(value / 1_000_000)}M€`;
  }
  if (Math.abs(value) >= 1_000) return `${Math.round(value / 1_000).toLocaleString("fr-FR")}K€`;
  return formatPrice(value);
}
