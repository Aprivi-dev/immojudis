import type { AuctionSale } from "@/lib/types";

/** Vrai si la précision laisse espérer un bâtiment : sinon inutile de charger la vérification complète. */
export function precisionMayBeBuilding(precision: AuctionSale["location_precision"]): boolean {
  const value = typeof precision === "string" ? precision.trim().toLowerCase() : "";
  return value === "address" || value === "parcel";
}
