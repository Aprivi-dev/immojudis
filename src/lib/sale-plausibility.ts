import { propertyFamily } from "@/lib/property-type-family";
import { getRecordedSurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";

/**
 * Contrôles de vraisemblance d'une vente, lus sur ses seuls champs publiés : ce que la fiche liste
 * « à vérifier » quand l'écart entre la mise à prix et la valeur estimée sort de la plage plausible
 * (`isSignificantMarketGap`, `market-gap.ts`). Aucun texte ici : des constats typés, que la fiche
 * met en mots (`MarketGapPlausibilityNotice`). Une donnée absente ne produit aucun constat, et
 * aucune valeur n'est déduite d'une autre (ni pièces tirées des chambres, ni type tiré du titre).
 *
 * Les droits partiels (nue-propriété, usufruit, quote-part) ne sont pas contrôlés : le pipeline les
 * range dans `raw_payload`, qu'aucune vue de la fiche ne transmet au navigateur.
 */
export type SalePlausibilityInput = Pick<
  AuctionSale,
  | "title"
  | "property_type"
  | "rooms_count"
  | "app_surface_m2"
  | "habitable_surface_m2"
  | "carrez_surface_m2"
>;

/** Les familles pour lesquelles une surface par pièce et une surface minimale ont un sens. */
type HousingFamily = "apartment" | "house";

export type SalePlausibilityFinding =
  /** Le titre donne une surface que la surface retenue ne retrouve pas. */
  | { kind: "title_surface_mismatch"; titleSurfaceM2: number; recordedSurfaceM2: number }
  /** Surface qu'aucun logement ne peut avoir ; `rooms` quand le nombre de pièces est publié. */
  | {
      kind: "surface_impossible_for_type";
      surfaceM2: number;
      family: HousingFamily;
      rooms: number | null;
    }
  /** Surface trop petite ou trop grande pour le nombre de pièces publié. */
  | {
      kind: "surface_per_room";
      direction: "too_small" | "too_large";
      surfaceM2: number;
      family: HousingFamily;
      rooms: number;
    };

/**
 * Rapport au-delà duquel la surface du titre et la surface retenue ne décrivent plus la même
 * chose (la plus grande divisée par la plus petite). En deçà, l'écart s'explique par l'arrondi d'un
 * titre (« 85 m² » pour 84,6) ou par la nature de la surface (habitable, Carrez, utile), qui
 * diffèrent rarement de plus de 20 %.
 */
export const TITLE_SURFACE_MAX_RATIO = 1.25;

/**
 * Surface sous laquelle un appartement ou une maison est impossible. Bien en dessous des 9 m² exigés
 * pour la pièce principale d'un logement décent (décret n° 2002-120, art. 4), pour qu'une chambre de
 * service mesurée au plus juste ne soit pas signalée.
 */
export const HOUSING_MIN_SURFACE_M2 = 5;

/**
 * Surface moyenne par pièce sous laquelle le nombre de pièces et la surface se contredisent. Même
 * une chambre de service (9 m² pour la pièce principale, voir ci-dessus) la dépasse ; un deux-pièces
 * de moins de 14 m² ou un quatre-pièces de moins de 28 m² n'est pas un logement courant.
 */
export const HOUSING_MIN_SURFACE_PER_ROOM_M2 = 7;

/**
 * Surface moyenne par pièce au-delà de laquelle le nombre de pièces et la surface se contredisent :
 * un trois-pièces de plus de 300 m². Borne haute large, pour laisser passer un loft ou une grange
 * aménagée ; au-delà, la surface est plus souvent celle du terrain ou de l'immeuble entier.
 */
export const HOUSING_MAX_SURFACE_PER_ROOM_M2 = 100;

function positive(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * « 85 m² », « 85,5 m2 », « 1 250 m² », et l'écriture scientifique d'un tableur recopiée telle
 * quelle (« 1,4E+2 m² », soit 140 m²). Au plus deux décimales : « 1.250 m² » (point des milliers ou
 * trois décimales ?) est ambigu et n'est pas lu. Un nombre collé à une lettre (« T4 120 m² ») ne
 * commence pas avant cette lettre.
 */
const SURFACE_IN_TEXT =
  /(?<![\p{L}\p{N}.,])(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,](\d{1,2}))?(?:\s?e\s?\+?(\d{1,2}))?\s?m(?:²|2)(?![\p{L}\p{N}])/gu;

/** Un mot d'annexe dans le même membre de phrase avant le nombre : la surface n'est pas celle du logement. */
const ANNEX_BEFORE =
  /\b(?:terrain|parcelle|jardin|cour|cave|balcon|terrasse|loggia|garage|parking|box|grenier|combles|dependances?|annexes?)\b[^,;:()\-–—/|+]*$/u;

/** Les surfaces du logement lues dans le titre, hors annexes (terrain, cave, balcon…). */
function titleSurfacesM2(title: string): number[] {
  const text = title
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("fr-FR");
  const surfaces: number[] = [];
  for (const match of text.matchAll(SURFACE_IN_TEXT)) {
    const before = text.slice(Math.max(0, (match.index ?? 0) - 30), match.index);
    if (ANNEX_BEFORE.test(before)) continue;
    const [, integer, decimals, exponent] = match;
    const value = Number(`${integer.replace(/\D/g, "")}.${decimals ?? "0"}e${exponent ?? "0"}`);
    if (value > 0 && Number.isFinite(value)) surfaces.push(value);
  }
  return surfaces;
}

function housingFamily(propertyType: string | null): HousingFamily | null {
  const family = propertyFamily(propertyType);
  return family === "apartment" || family === "house" ? family : null;
}

export function salePlausibilityFindings(sale: SalePlausibilityInput): SalePlausibilityFinding[] {
  const findings: SalePlausibilityFinding[] = [];
  const surfaceM2 = getRecordedSurface(sale);
  if (surfaceM2 == null) return findings;

  // Plusieurs surfaces dans le titre : on ne sait pas laquelle est celle du logement.
  const titleSurfaces = sale.title ? titleSurfacesM2(sale.title) : [];
  if (titleSurfaces.length === 1) {
    const [titleSurfaceM2] = titleSurfaces;
    const ratio = Math.max(titleSurfaceM2, surfaceM2) / Math.min(titleSurfaceM2, surfaceM2);
    if (ratio > TITLE_SURFACE_MAX_RATIO) {
      findings.push({
        kind: "title_surface_mismatch",
        titleSurfaceM2,
        recordedSurfaceM2: surfaceM2,
      });
    }
  }

  const family = housingFamily(sale.property_type);
  if (family == null) return findings;
  const rooms = positive(sale.rooms_count);
  const validRooms = rooms != null && rooms >= 1 ? rooms : null;

  // Une surface impossible rend la surface par pièce sans objet : un seul constat.
  if (surfaceM2 < HOUSING_MIN_SURFACE_M2) {
    findings.push({ kind: "surface_impossible_for_type", surfaceM2, family, rooms: validRooms });
    return findings;
  }
  if (validRooms == null) return findings;
  const perRoom = surfaceM2 / validRooms;
  if (perRoom < HOUSING_MIN_SURFACE_PER_ROOM_M2 || perRoom > HOUSING_MAX_SURFACE_PER_ROOM_M2) {
    findings.push({
      kind: "surface_per_room",
      direction: perRoom < HOUSING_MIN_SURFACE_PER_ROOM_M2 ? "too_small" : "too_large",
      surfaceM2,
      family,
      rooms: validRooms,
    });
  }
  return findings;
}
