import { isInFrance } from "@/lib/france-bounds";
import { getMapboxAccessToken } from "@/lib/mapbox";
import { computeAcquisitionCosts, type AcquisitionCostOptions } from "@/lib/profitability";
import {
  defaultRentPerM2,
  isRentApplicable,
  rentalYieldWithheldReason,
  type RentReference,
} from "@/lib/rent-reference";
import { saleYieldFeeOptions } from "@/lib/sale-yield-fees";
import type { SaleSurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";

export type GeoPoint = { lat: number; lng: number; label?: string };

const EARTH_KM = 6371;
/** La France et ses territoires d'outre-mer, que Mapbox range chacun sous son propre code de pays. */
const GEOCODING_COUNTRIES = "fr,gp,mq,gf,re,yt,pm,bl,mf";
/** Centre de la métropole : entre deux lieux du même nom, celui de métropole passe devant. */
const GEOCODING_PROXIMITY = "2.5,46.6";
/** Score du géocodeur public (0 à 1) sous lequel sa réponse n'est pas le lieu cherché. */
const FRENCH_API_MIN_SCORE = 0.6;

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(h));
}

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

/**
 * Rendement brut indicatif : loyer de référence annuel rapporté au coût total
 * d'acquisition (prix + émoluments, droits, honoraires et frais préalables),
 * pas au seul prix. `null` quand aucun loyer de référence local n'existe.
 *
 * `rent` : la référence de loyer de la vente (carte ANIL à la commune, voir `rent-reference.server.ts`) ;
 * absente, le loyer départemental sert de repli.
 * `fees` : les frais du régime de la vente (`saleYieldFeeOptions`) ; absents, ceux du tribunal.
 */
export function estimateGrossYieldPct(
  price: number | null | undefined,
  surface: number | null | undefined,
  department: string | null | undefined,
  rent?: RentReference | null,
  fees?: AcquisitionCostOptions,
): number | null {
  if (!price || !surface || price <= 0 || surface <= 0) return null;
  const rentPerM2 = defaultRentPerM2(department, rent);
  if (rentPerM2 == null) return null;
  const annualRent = surface * rentPerM2 * 12;
  const { totalCost } = computeAcquisitionCosts({ ...fees, price, department });
  return totalCost > 0 ? (annualRent / totalCost) * 100 : null;
}

/**
 * Rendement brut indicatif d'une vente : `null` pour un bien qui n'est pas un logement (terrain,
 * parking, local…), sans loyer de référence ou pour un bien occupé
 * (`rentalYieldWithheldReason`) ; sinon `estimateGrossYieldPct` avec la référence de la
 * vente (carte ANIL à la commune) ou, à défaut, le loyer départemental, et les frais du RÉGIME de la vente
 * (tribunal, bougie, vente interactive : `saleYieldFeeOptions`), comme le rapport. `null` aussi pour un droit
 * partiel (`partial_rights`) : le loyer est celui d'une pleine propriété.
 */
export function estimateSaleGrossYieldPct(
  sale: YieldSale,
  surface: number | null | undefined,
  rent?: RentReference | null,
): number | null {
  return sale.partial_rights ? null : fullOwnershipYieldPct(sale, surface, rent);
}

type YieldSale = Partial<AuctionSale> & {
  starting_price_eur?: number | null;
  department?: string | null;
  property_type?: string | null;
};

/** Le rendement de `estimateSaleGrossYieldPct`, sans regarder si la vente porte sur un droit partiel. */
function fullOwnershipYieldPct(
  sale: YieldSale,
  surface: number | null | undefined,
  rent?: RentReference | null,
): number | null {
  // Un type inconnu ou absent n'a de loyer de référence que si la vente a une surface (celle passée ici).
  if (!isRentApplicable({ ...sale, app_surface_m2: sale.app_surface_m2 ?? surface })) return null;
  if (rentalYieldWithheldReason(sale) != null) return null;
  return estimateGrossYieldPct(
    sale.starting_price_eur,
    surface,
    sale.department,
    rent,
    saleYieldFeeOptions(sale),
  );
}

/** Rendement brut à la mise à prix : valeur centrale et, quand la source donne les bornes du loyer, la fourchette. */
export type GrossYieldRange = {
  centralPct: number;
  /** Rendement au bas de la fourchette de loyer ; `null` : la référence ne donne pas de borne. */
  lowPct: number | null;
  /** Rendement en haut de la fourchette de loyer ; `null` : idem. */
  highPct: number | null;
};

/**
 * Rendement brut à la mise à prix d'une vente, avec sa fourchette : le loyer de référence est remplacé par les bornes
 * de l'intervalle de prédiction de l'ANIL (`lowPerM2`, `highPerM2`), avec les mêmes frais d'acquisition que
 * `estimateSaleGrossYieldPct`. Rend `null` dans les mêmes cas que lui, sauf pour un droit partiel : la fiche écrit
 * alors elle-même le motif à la place du rendement (`YIELD_WITHHELD_PARTIAL_RIGHTS`).
 */
export function estimateSaleGrossYieldRange(
  sale: YieldSale,
  surface: number | null | undefined,
  rent?: RentReference | null,
): GrossYieldRange | null {
  const centralPct = fullOwnershipYieldPct(sale, surface, rent);
  if (centralPct == null || !surface || !sale.starting_price_eur) return null;
  const { totalCost } = computeAcquisitionCosts({
    ...saleYieldFeeOptions(sale),
    price: sale.starting_price_eur,
    department: sale.department,
  });
  const at = (perM2: number | null | undefined) =>
    perM2 != null && Number.isFinite(perM2) && perM2 > 0 && totalCost > 0
      ? ((surface * perM2 * 12) / totalCost) * 100
      : null;
  return { centralPct, lowPct: at(rent?.lowPerM2), highPct: at(rent?.highPerM2) };
}

/**
 * Prix au m², ou `null` sans prix ni surface. `kind` : la nature de la surface (`getSaleSurface(sale).kind`),
 * obligatoire pour que chaque appelant la dise. Seule une surface mesurée (« recorded ») ou un terrain (« land »)
 * donne un prix. Une surface « estimated » (20 m² présumés d'un studio ou d'un T1 sans surface publiée) n'est pas
 * une mesure : le prix au m² qui en sortirait serait inventé (filtre, CSV, API, alertes, carte, comparaison,
 * statistiques, écart avec le marché), il est refusé, comme une nature absente ou inconnue.
 */
export function pricePerM2(
  price: number | null | undefined,
  surface: number | null | undefined,
  kind: SaleSurface["kind"],
): number | null {
  if (kind !== "recorded" && kind !== "land") return null;
  if (!price || !surface || surface <= 0) return null;
  return price / surface;
}

/**
 * Prix au m² de la mise à prix d'une vente du catalogue (cartes, carte, filtre, alertes, export, statistiques).
 * `null` aussi pour un droit partiel : il se lirait comme celui d'une pleine propriété.
 */
export function salePricePerM2(
  sale: Pick<AuctionSale, "starting_price_eur" | "partial_rights">,
  surface: Pick<SaleSurface, "value" | "kind">,
): number | null {
  return sale.partial_rights
    ? null
    : pricePerM2(sale.starting_price_eur, surface.value, surface.kind);
}
