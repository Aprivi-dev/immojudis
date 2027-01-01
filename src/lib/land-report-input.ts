import { propertyPointPrecision } from "./building-position";
import {
  listingCadastralReferences,
  type ListingCadastralText,
  type StructuredCadastralParcel,
} from "./cadastre-analysis";
import { sanitizeAuctionSaleForDisplay } from "./listing-data-cleanup";
import type { AuctionSale } from "./types";
import type { LandLocationInput, LandParcelReference } from "./land-report-types";

/**
 * Les références cadastrales qui prouvent la parcelle vendue : écrites dans l'annonce, ou enregistrées
 * avec leur commune. Jamais celles d'un résumé automatique, ni la parcelle trouvée sous un point.
 */
export function soldParcelReferences(
  sale: ListingCadastralText,
  storedParcels: StructuredCadastralParcel[],
): LandParcelReference[] {
  const proven = storedParcels.filter(
    (parcel) =>
      validInsee(parcel.codeInsee) && !/point|geocod|centroid/i.test(parcel.matchKind ?? ""),
  );
  const references: LandParcelReference[] = listingCadastralReferences(sale).flatMap(
    ({ section, number, prefix }) =>
      section && number
        ? [
            {
              codeInsee: proven[0]?.codeInsee ?? null,
              section,
              number,
              prefix: prefix ?? null,
              source: "listing" as const,
            },
          ]
        : [],
  );
  for (const { codeInsee, parcelId, section, parcelNumber } of proven) {
    if (!section || !parcelNumber) continue;
    const alreadyPresent = references.some(
      (reference) =>
        reference.section.padStart(2, "0") === section.padStart(2, "0") &&
        Number(reference.number) === Number(parcelNumber),
    );
    if (alreadyPresent) continue;
    references.push({
      codeInsee,
      section,
      number: parcelNumber,
      // Identifiant cadastral : commune (5), préfixe (3), section (2), numéro (4).
      ...(parcelId?.length === 14 ? { prefix: parcelId.slice(5, 8) } : {}),
      source: "stored",
    });
  }
  return references;
}

export function landLocationInputFromSale(
  originalSale: AuctionSale,
  storedParcels: StructuredCadastralParcel[] = [],
): LandLocationInput {
  const sale = sanitizeAuctionSaleForDisplay(originalSale);
  const references = soldParcelReferences(sale, storedParcels);
  // Précision de la position (`location_precision`) : un centre de commune n'est pas la position du bien, il
  // compte comme une position absente (aucune coordonnée n'est transmise aux sources de risques).
  const writtenPrecision =
    typeof sale.location_precision === "string" ? sale.location_precision.trim().toLowerCase() : "";
  const locationPrecision = /^(?:address|parcel)$/.test(writtenPrecision)
    ? propertyPointPrecision(sale)
    : writtenPrecision || null;
  const hasCoordinates =
    locationPrecision !== "municipality" &&
    typeof sale.latitude === "number" &&
    typeof sale.longitude === "number" &&
    Number.isFinite(sale.latitude) &&
    Number.isFinite(sale.longitude) &&
    Math.abs(sale.latitude) <= 90 &&
    Math.abs(sale.longitude) <= 180;
  return {
    address: sale.address,
    postalCode: sale.postal_code,
    city: sale.city,
    codeInsee: references.find((reference) => reference.codeInsee)?.codeInsee ?? null,
    coordinates: hasCoordinates ? { latitude: sale.latitude!, longitude: sale.longitude! } : null,
    locationPrecision,
    references,
  };
}

function validInsee(value: unknown): value is string {
  return typeof value === "string" && /^(?:\d{5}|2[AB]\d{3})$/.test(value);
}
