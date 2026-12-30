import { counted } from "@/lib/format/counted";
import { seoSurface } from "@/lib/seo";
import type { AuctionSale } from "@/lib/types";

/** Property types whose land surface describes the property itself (not a co-ownership parcel). */
const LAND_TYPES = new Set(["house", "land", "building", "mixed"]);

const AMENITIES: Array<[keyof AuctionSale, string]> = [
  ["has_garden", "Jardin"],
  ["has_terrace", "Terrasse"],
  ["has_pool", "Piscine"],
  ["has_garage", "Garage"],
  ["has_air_conditioning", "Climatisation"],
  ["has_double_glazing", "Double vitrage"],
];

/** « 3 pièces dont 2 chambres », « 2 chambres » ou `null` : seulement ce que l'annonce indique. */
export function roomsPhrase(sale: AuctionSale): string | null {
  const rooms = sale.rooms_count != null && sale.rooms_count > 0 ? sale.rooms_count : null;
  const bedrooms =
    sale.bedrooms_count != null && sale.bedrooms_count > 0 ? sale.bedrooms_count : null;
  if (rooms)
    return `${counted(rooms, "pièce")}${bedrooms ? ` dont ${counted(bedrooms, "chambre")}` : ""}`;
  return bedrooms ? counted(bedrooms, "chambre") : null;
}

/** Surface du terrain quand elle décrit le bien lui-même (maison, terrain, immeuble), sinon `null`. */
export function landSurface(sale: AuctionSale): string | null {
  return LAND_TYPES.has(sale.property_type ?? "") && sale.land_surface_m2 != null
    ? seoSurface(Number(sale.land_surface_m2))
    : null;
}

/**
 * Équipements que l'annonce mentionne (« Jardin », « 2 places de stationnement »). Une mention absente
 * n'est pas une absence : rien n'est dit de ce que l'annonce tait.
 */
export function saleAmenities(sale: AuctionSale): string[] {
  const amenities = AMENITIES.filter(([key]) => sale[key] === true).map(([, text]) => text);
  const parking = sale.parking_count != null ? Number(sale.parking_count) : 0;
  if (parking > 0 && !amenities.includes("Garage")) {
    amenities.push(counted(parking, "place") + " de stationnement");
  }
  return amenities;
}
