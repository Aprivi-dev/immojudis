import { useEffect, useState } from "react";
import type { GeoPoint } from "@/lib/geo";
import { geocodeAddress, geocodeAdministrativeArea } from "@/lib/geocoding";
import { departmentSearchValues, resolveFrenchGeoSearch } from "@/lib/search/french-geo-search";

/**
 * Centre (et zoom) de la zone cherchée, commune, département ou région, pour cadrer la carte. Lu
 * seulement quand la carte est affichée ; `null` sans zone, ou quand la zone n'a pas de centre unique.
 */
export function useLocationCenter(
  geographicLabel: string,
  mapVisible: boolean,
): (GeoPoint & { zoom?: number }) | null {
  const [locationCenter, setLocationCenter] = useState<(GeoPoint & { zoom?: number }) | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!mapVisible || !geographicLabel) {
      setLocationCenter(null);
      return;
    }
    const scope = resolveFrenchGeoSearch(geographicLabel);
    // Plusieurs départements : aucun centre unique, la carte garde le cadrage des résultats.
    if (scope.kind === "department" && scope.departments.length > 1) {
      setLocationCenter(null);
      return;
    }
    const administrative = scope.kind === "department" || scope.kind === "region";
    const label =
      scope.kind === "department"
        ? (departmentSearchValues(scope.departments).find(
            (value) => !scope.departments.includes(value),
          ) ?? geographicLabel)
        : geographicLabel;
    const request = administrative ? geocodeAdministrativeArea(label) : geocodeAddress(label);
    request.then((point) => {
      if (!cancelled)
        setLocationCenter(
          point
            ? {
                ...point,
                zoom: scope.kind === "region" ? 6 : scope.kind === "department" ? 7.5 : 10,
              }
            : null,
        );
    });
    return () => {
      cancelled = true;
    };
  }, [geographicLabel, mapVisible]);
  return locationCenter;
}
