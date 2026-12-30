import { DPE_CLASSES, type DpeClass } from "@/lib/dpe";
import type { GeoPoint } from "@/lib/geo";
import { geocodeAddress } from "@/lib/geocoding";
import type { SalesSearchParams } from "@/lib/search/search-url-state";
import type { WatchedZoneInput } from "@/lib/watched-zones";

// Servi avec ce module à `use-create-alert`, qui le charge à la demande : un import de plus y copierait ses dépendances.
export { buildAlertName } from "@/lib/alert-name";

/** Centre d'une recherche « autour de » ; `null` sans adresse, ou si elle est introuvable. */
export async function alertCenterFromSearch(
  { aroundAddress }: SalesSearchParams,
  center: GeoPoint | null,
): Promise<GeoPoint | null> {
  return aroundAddress ? (center ?? geocodeAddress(aroundAddress)) : null;
}

export function watchedZoneInputFromSearch(
  search: SalesSearchParams & { postalCode?: string },
  /** `alertCenterFromSearch`. */
  center: GeoPoint | null,
): WatchedZoneInput | null {
  const alertDefaults = alertDefaultsFromSearch(search);

  if (center) {
    return {
      name: clampZoneName(`Rayon ${center.label ?? search.aroundAddress}`),
      zoneKind: "radius",
      department: search.department ?? null,
      city: search.city ?? null,
      centerLat: center.lat,
      centerLng: center.lng,
      radiusKm: search.aroundRadius ?? 10,
      alertDefaults,
      isActive: true,
    };
  }

  if (search.city) {
    return {
      name: clampZoneName(
        search.department ? `${search.city} (${search.department})` : search.city,
      ),
      zoneKind: "city",
      department: search.department ?? null,
      city: search.city,
      alertDefaults,
      isActive: true,
    };
  }

  if (search.postalCode) {
    return {
      name: `Code postal ${search.postalCode}`,
      zoneKind: "postal_code",
      department: search.department ?? null,
      postalCodePrefix: search.postalCode,
      alertDefaults,
      isActive: true,
    };
  }

  if (search.department) {
    return {
      name: `Département ${search.department}`,
      zoneKind: "department",
      department: search.department,
      alertDefaults,
      isActive: true,
    };
  }

  return null;
}

function alertDefaultsFromSearch(search: SalesSearchParams): WatchedZoneInput["alertDefaults"] {
  return {
    maxPriceEur: search.maxPrice ?? null,
    minSurfaceM2: search.minSqft ?? null,
    minInvestmentScore: search.minScore ?? null,
    maxPricePerM2: search.maxPricePerM2 ?? null,
    minYieldPct: search.minYield ?? null,
    minMarketDiscountPct: search.minMarketDiscount ?? null,
    dpeClasses: (search.dpeClasses ?? []).filter((value): value is DpeClass =>
      DPE_CLASSES.includes(value as DpeClass),
    ),
    requireHouseWithLand: Boolean(search.houseWithLand),
  };
}

function clampZoneName(value: string): string {
  return value.trim().slice(0, 120) || "Zone surveillée";
}
