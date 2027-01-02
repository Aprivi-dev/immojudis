import { propertyPointPrecision } from "./building-position";
import {
  isPointMatch,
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
    (parcel) => validInsee(parcel.codeInsee) && !isPointMatch(parcel.matchKind),
  );
  const written = listingCadastralReferences(sale);
  const references: LandParcelReference[] = written.flatMap(({ section, number, prefix }) => {
    if (!section || !number) return [];
    const same = proven.filter((parcel) => isSameParcelNumber(parcel, { section, number }));
    const storedPrefixes = new Set(same.map(storedPrefix));
    return [
      {
        codeInsee: (same[0] ?? proven[0])?.codeInsee ?? null,
        section,
        number,
        prefix: prefix ?? (storedPrefixes.size === 1 ? [...storedPrefixes][0]! : null),
        source: "listing" as const,
      },
    ];
  });
  for (const parcel of proven) {
    const { codeInsee, section, parcelNumber } = parcel;
    if (!section || !parcelNumber) continue;
    if (references.some((reference) => isSameParcelNumber(parcel, reference))) continue;
    references.push({
      codeInsee,
      section,
      number: parcelNumber,
      prefix: storedPrefix(parcel),
      source: "stored",
    });
  }
  return references;
}

/** Les parcelles lues dans une pièce de la vente, et leur contenance totale écrite. */
export type DocumentParcels = {
  parcels: { section: string; number: string; prefix: string | null }[];
  areaM2: number | null;
};

/**
 * Ajoute les références d'une pièce à celles de l'annonce. Celles-ci restent telles quelles quand elles disent déjà tout ; une
 * pièce qui les cite toutes et d'autres en plus les remplace. Deux origines côte à côte veulent donc dire un désaccord, que
 * `landParcelCertainty` rend « à confirmer ».
 */
function withDocumentReferences(
  stated: LandParcelReference[],
  { parcels }: DocumentParcels,
): LandParcelReference[] {
  if (parcels.every((parcel) => stated.some((reference) => isSameReference(parcel, reference)))) {
    return stated;
  }
  const codeInsee = stated.find((reference) => reference.codeInsee)?.codeInsee ?? null;
  const cited = parcels.map((parcel): LandParcelReference => {
    const same = stated.find((reference) => isSameReference(parcel, reference));
    return {
      ...parcel,
      codeInsee,
      prefix: parcel.prefix ?? same?.prefix ?? null,
      source: "document",
    };
  });
  return [
    ...cited,
    ...stated.filter((reference) => !parcels.some((parcel) => isSameReference(parcel, reference))),
  ];
}

type Reference = Pick<LandParcelReference, "section" | "number" | "prefix">;

/** Un préfixe absent ne distingue rien. */
export function isSameReference(left: Reference, right: Reference): boolean {
  return (
    left.section.padStart(2, "0") === right.section.padStart(2, "0") &&
    Number(left.number) === Number(right.number) &&
    (!left.prefix || !right.prefix || left.prefix === right.prefix)
  );
}

function isSameParcelNumber(
  { section, parcelNumber }: StructuredCadastralParcel,
  reference: Pick<LandParcelReference, "section" | "number">,
): boolean {
  if (!section || !parcelNumber) return false;
  return isSameReference({ section, number: parcelNumber }, { ...reference, prefix: null });
}

/** Identifiant cadastral : commune (5), préfixe (3), section (2), numéro (4). */
function storedPrefix({ parcelId }: StructuredCadastralParcel): string | null {
  return parcelId?.length === 14 ? parcelId.slice(5, 8) : null;
}

export function landLocationInputFromSale(
  originalSale: AuctionSale,
  storedParcels: StructuredCadastralParcel[] = [],
  document: DocumentParcels | null = null,
): LandLocationInput {
  const sale = sanitizeAuctionSaleForDisplay(originalSale);
  const stated = soldParcelReferences(sale, storedParcels);
  const references = document ? withDocumentReferences(stated, document) : stated;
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
    ...(document?.areaM2 && references !== stated ? { documentAreaM2: document.areaM2 } : {}),
  };
}

function validInsee(value: unknown): value is string {
  return typeof value === "string" && /^(?:\d{5}|2[AB]\d{3})$/.test(value);
}
