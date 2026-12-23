import { propertyFamily } from "@/lib/property-type-family";
import { getDisplaySurface, MIN_DWELLING_SURFACE_M2 } from "@/lib/surface";
import { isBuiltSurfaceInBounds, SURFACE_NUMBER, surfaceNumberAt } from "@/lib/surface-in-text";
import type { AuctionSale } from "@/lib/types";

/**
 * Contrôles de vraisemblance d'une vente, lus sur ses seuls champs publiés : ce que la fiche liste
 * « à vérifier » quand l'écart entre la mise à prix et la valeur estimée sort de la plage plausible
 * (`isSignificantMarketGap`, `market-gap.ts`). Aucun texte ici : des constats typés, que la fiche
 * met en mots (`MarketGapPlausibilityNotice`). Une donnée absente ou douteuse ne produit aucun
 * constat, et aucune valeur n'est déduite d'une autre (ni pièces tirées des chambres, ni type tiré
 * du titre, ni surface présumée).
 *
 * Les droits partiels (nue-propriété, usufruit, quote-part) ne sont pas contrôlés : le pipeline les
 * range dans `raw_payload`, qu'aucune vue de la fiche ne transmet au navigateur. Une vente dont l'annonce
 * en mentionne un n'est pas estimée (`partial-rights.ts`) : elle n'a donc pas d'écart à contrôler.
 */
export type SalePlausibilityInput = Pick<
  AuctionSale,
  | "title"
  | "property_type"
  | "rooms_count"
  | "app_surface_m2"
  | "habitable_surface_m2"
  | "carrez_surface_m2"
  | "land_surface_m2"
  | "app_surface_kind"
  | "surface_scope"
>;

/** Les familles pour lesquelles une surface par pièce et une surface minimale ont un sens. */
type HousingFamily = "apartment" | "house";

export type SalePlausibilityFinding =
  /** Le titre donne une surface que la surface affichée sur la fiche ne retrouve pas. */
  | { kind: "title_surface_mismatch"; titleSurfaceM2: number; recordedSurfaceM2: number }
  /** Surface qu'aucun logement ne peut avoir ; `rooms` quand le nombre de pièces est publié. */
  | {
      kind: "surface_impossible_for_type";
      surfaceM2: number;
      family: HousingFamily;
      rooms: number | null;
    }
  /** Surface trop petite ou trop grande pour le nombre de pièces publié (deux pièces au moins). */
  | {
      kind: "surface_per_room";
      direction: "too_small" | "too_large";
      surfaceM2: number;
      family: HousingFamily;
      rooms: number;
    };

/**
 * Rapport au-delà duquel la surface du titre et la surface affichée ne décrivent plus la même
 * chose (la plus grande divisée par la plus petite). En deçà, l'écart s'explique par la nature de la
 * surface (habitable, Carrez, utile), qui diffèrent rarement de plus de 20 %.
 */
export const TITLE_SURFACE_MAX_RATIO = 1.25;

/**
 * Hors local commercial et bien mixte, le titre est fabriqué par le pipeline à partir de la même
 * surface, arrondie à l'entier (`build_display_title`, `asset_normalization.py`) : un écart d'au plus
 * un demi-mètre carré est cet arrondi (« 1 m² » pour 1,4), jamais une incohérence.
 */
const TITLE_SURFACE_ROUNDING_M2 = 0.5;

/**
 * Surface moyenne par pièce sous laquelle le nombre de pièces et la surface se contredisent : un
 * deux-pièces de moins de 14 m² ou un quatre-pièces de moins de 28 m² n'est pas un logement courant.
 */
export const HOUSING_MIN_SURFACE_PER_ROOM_M2 = 7;

/**
 * Surface moyenne par pièce au-delà de laquelle le nombre de pièces et la surface se contredisent :
 * un trois-pièces de plus de 300 m². Borne haute large, pour laisser passer une grange aménagée ;
 * au-delà, la surface est plus souvent celle du terrain ou de l'immeuble entier.
 */
export const HOUSING_MAX_SURFACE_PER_ROOM_M2 = 100;

/**
 * Nombre de pièces à partir duquel la surface par pièce est contrôlée. Un logement d'une pièce n'a
 * pas de surface par pièce qui le distingue : une chambre de service (au moins
 * `MIN_DWELLING_SURFACE_M2`) comme un loft de 120 m² sont des une-pièce.
 */
const MIN_ROOMS_FOR_SURFACE_PER_ROOM = 2;

/**
 * Portées de surface qui ne couvrent pas tout le bien (une partie, une pièce ou une annexe, ou une
 * portée inconnue) : la surface ne se compare ni au titre, ni au type, ni aux pièces. Les mêmes que
 * le pipeline, qui ne met alors aucune surface dans le titre (`build_display_title`).
 */
const PARTIAL_SURFACE_SCOPES = new Set(["partial", "room_or_annex", "unknown"]);

/** « 85 m² », « 85,5 m2 », « 1 250 M2 » : un nombre (`SURFACE_NUMBER`) qui ne suit ni lettre ni chiffre. */
const SURFACE_IN_TITLE = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,])(${SURFACE_NUMBER})\s*m(?:²|2)(?![\p{L}\p{N}])`,
  "giu",
);

/**
 * Ce qui peut précéder la surface du logement dans un titre, et rien d'autre : la désignation du
 * bien (les libellés des titres fabriqués par le pipeline, sauf « Terrain », et les noms courants
 * d'un logement), un « T4 » ou « F3 », puis « de ». Tout autre mot (« Maison avec piscine 300 m² »,
 * « Appartement 3 pièces de 12 m² », « Lot 7 120 m² ») laisse un doute sur ce que la surface
 * désigne : elle n'est pas lue.
 */
const TITLE_DESIGNATION_BEFORE_SURFACE =
  /^\s*(?:appartement|maison|immeuble|studio|studette|duplex|triplex|loft|pavillon|villa|logement|annexe|parking|local(?:\s+commercial)?|bien\s+(?:immobilier|mixte))(?:\s+[tf]\d{1,2})?(?:\s+de)?\s*$/iu;

function positive(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * La surface du logement lue dans le titre, ou `null` : titre sans surface, avec plusieurs surfaces
 * (on ne sait pas laquelle est celle du logement), ou dont la surface ne suit pas directement la
 * désignation du bien.
 */
function titleSurfaceM2(title: string): number | null {
  const matches = [...title.matchAll(SURFACE_IN_TITLE)];
  if (matches.length !== 1) return null;
  const [match] = matches;
  const start = match.index ?? 0;
  if (!TITLE_DESIGNATION_BEFORE_SURFACE.test(title.slice(0, start))) return null;
  const value = surfaceNumberAt(title, start, match[1] ?? "");
  return isBuiltSurfaceInBounds(value) ? value : null;
}

function housingFamily(propertyType: string | null): HousingFamily | null {
  const family = propertyFamily(propertyType);
  return family === "apartment" || family === "house" ? family : null;
}

export function salePlausibilityFindings(sale: SalePlausibilityInput): SalePlausibilityFinding[] {
  const findings: SalePlausibilityFinding[] = [];
  // La surface du logement telle que la fiche l'affiche : ni terrain, ni surface présumée.
  const surface = getDisplaySurface(sale);
  const scope = sale.surface_scope?.trim().toLocaleLowerCase("fr-FR") ?? "";
  if (surface.kind !== "recorded" || surface.value == null || PARTIAL_SURFACE_SCOPES.has(scope)) {
    return findings;
  }
  const surfaceM2 = surface.value;

  const titleSurface = sale.title ? titleSurfaceM2(sale.title) : null;
  if (
    titleSurface != null &&
    Math.max(titleSurface, surfaceM2) / Math.min(titleSurface, surfaceM2) >
      TITLE_SURFACE_MAX_RATIO &&
    Math.abs(titleSurface - surfaceM2) > TITLE_SURFACE_ROUNDING_M2
  ) {
    findings.push({
      kind: "title_surface_mismatch",
      titleSurfaceM2: titleSurface,
      recordedSurfaceM2: surfaceM2,
    });
  }

  const family = housingFamily(sale.property_type);
  if (family == null) return findings;
  const rooms = positive(sale.rooms_count);

  // Une surface impossible rend la surface par pièce sans objet : un seul constat.
  if (surfaceM2 < MIN_DWELLING_SURFACE_M2) {
    findings.push({
      kind: "surface_impossible_for_type",
      surfaceM2,
      family,
      rooms: rooms != null && rooms >= 1 ? rooms : null,
    });
    return findings;
  }
  if (rooms == null || rooms < MIN_ROOMS_FOR_SURFACE_PER_ROOM) return findings;
  const perRoom = surfaceM2 / rooms;
  if (perRoom < HOUSING_MIN_SURFACE_PER_ROOM_M2 || perRoom > HOUSING_MAX_SURFACE_PER_ROOM_M2) {
    findings.push({
      kind: "surface_per_room",
      direction: perRoom < HOUSING_MIN_SURFACE_PER_ROOM_M2 ? "too_small" : "too_large",
      surfaceM2,
      family,
      rooms,
    });
  }
  return findings;
}
