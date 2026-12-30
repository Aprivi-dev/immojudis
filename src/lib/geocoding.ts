import { isInFrance } from "@/lib/france-bounds";
import type { GeoPoint } from "@/lib/geo";
import { getMapboxAccessToken } from "@/lib/mapbox";

/** La France et ses territoires d'outre-mer, que Mapbox range chacun sous son propre code de pays. */
const GEOCODING_COUNTRIES = "fr,gp,mq,gf,re,yt,pm,bl,mf";
/** Centre de la métropole : entre deux lieux du même nom, celui de métropole passe devant. */
const GEOCODING_PROXIMITY = "2.5,46.6";
/** Score du géocodeur public (0 à 1) sous lequel sa réponse n'est pas le lieu cherché. */
const FRENCH_API_MIN_SCORE = 0.6;

export async function geocodeAddress(q: string): Promise<GeoPoint | null> {
  const mapboxPoint = await geocodeAddressWithMapbox(q);
  if (mapboxPoint) return mapboxPoint;
  return geocodeAddressWithFrenchApi(q);
}

export function geocodeAdministrativeArea(q: string): Promise<GeoPoint | null> {
  return geocodeAddressWithMapbox(q, true);
}

async function geocodeAddressWithMapbox(
  q: string,
  administrative = false,
): Promise<GeoPoint | null> {
  const token = getMapboxAccessToken();
  if (!token) return null;

  const params = new URLSearchParams({
    q,
    access_token: token,
    autocomplete: "false",
    country: GEOCODING_COUNTRIES,
    proximity: GEOCODING_PROXIMITY,
    language: "fr",
    limit: "1",
    types: administrative
      ? "region,district"
      : "address,street,postcode,place,locality,neighborhood",
  });
  const url = `https://api.mapbox.com/search/geocode/v6/forward?${params.toString()}`;

  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      features?: Array<{
        geometry?: { coordinates?: [number, number] };
        properties?: {
          full_address?: string;
          name?: string;
          place_formatted?: string;
        };
      }>;
    };
    const feature = json.features?.[0];
    const coordinates = feature?.geometry?.coordinates;
    if (!coordinates) return null;
    const [lng, lat] = coordinates;
    if (!isInFrance(lat, lng)) return null;

    const label =
      feature.properties?.full_address ||
      [feature.properties?.name, feature.properties?.place_formatted].filter(Boolean).join(", ") ||
      q;

    return {
      lat,
      lng,
      label,
    };
  } catch {
    return null;
  }
}

// Fallback via the French government open API (no API key, no quota).
// https://adresse.data.gouv.fr/api-doc/adresse
async function geocodeAddressWithFrenchApi(q: string): Promise<GeoPoint | null> {
  const url = `https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(q)}&limit=1`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      features?: Array<{
        geometry: { coordinates: [number, number] };
        properties: { label: string; score?: number };
      }>;
    };
    const f = json.features?.[0];
    if (!f || !((f.properties.score ?? 0) >= FRENCH_API_MIN_SCORE)) return null;
    return {
      lat: f.geometry.coordinates[1],
      lng: f.geometry.coordinates[0],
      label: f.properties.label,
    };
  } catch {
    return null;
  }
}
