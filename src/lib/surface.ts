import { formatSurface } from "@/lib/format";
import { estimatedSurfaceLabel, STUDIO_ESTIMATED_SURFACE_M2 } from "@/lib/presumed-surface";
import { propertyFamily, type PropertyFamily } from "@/lib/property-type-family";

type SurfaceSaleLike = {
  title?: string | null;
  property_type?: string | null;
  app_surface_m2?: number | null;
  habitable_surface_m2?: number | null;
  carrez_surface_m2?: number | null;
  land_surface_m2?: number | null;
  app_surface_kind?: string | null;
  surface_scope?: string | null;
  rooms_count?: number | null;
  bedrooms_count?: number | null;
  surface_withheld?: boolean;
};

export type MarketValuationSurfaces = {
  builtSurfaceM2: number | null;
  landSurfaceM2: number | null;
  builtSurfaceEstimated: boolean;
  builtSurfaceAssumption: string | null;
  builtSurfaceUncertaintyPct: number | null;
  surfaceKind: string | null;
  surfaceScope: string | null;
};

export type SaleSurface = {
  value: number | null;
  estimated: boolean;
  label: string;
  metricLabel: string;
  kind: "recorded" | "estimated" | "land" | "none";
  helperText: string | null;
};

/**
 * Surface sous laquelle un bien n'est pas un logement (cave, parking, annexe) : la même borne que le
 * pipeline (`MIN_DWELLING_SURFACE_M2`, `services/data-pipeline/src/normalize.py`), qui reclasse en
 * annexe un « appartement » plus petit. C'est aussi la surface exigée pour la pièce principale d'un
 * logement décent (décret n° 2002-120, art. 4).
 */
export const MIN_DWELLING_SURFACE_M2 = 9;

function positiveSurface(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

// Famille du bien : celle du type quand il est connu, celle du titre seulement quand il ne l'est
// pas. Le titre ne change jamais un type connu : une maison titrée « Appartement T3 » est une maison.
function saleFamily(sale: SurfaceSaleLike): PropertyFamily {
  const family = propertyFamily(sale.property_type);
  return family === "unknown" ? propertyFamily(sale.title) : family;
}

// Studio : un appartement que son type ou son titre dit studio. Le titre précise la taille dans la
// famille, il ne fait pas d'un parking ou d'une maison un studio.
function isStudioSale(sale: SurfaceSaleLike): boolean {
  const text = [sale.property_type, sale.title].filter(Boolean).join(" ").toLowerCase();
  return saleFamily(sale) === "apartment" && /\b(studio|studette)\b/.test(text);
}

// Appartement 1 pièce (T1) : même estimation qu'un studio, mais uniquement si le
// nombre de pièces est renseigné et ne dépasse pas 1.
function isSingleRoomApartment(sale: SurfaceSaleLike): boolean {
  const rooms = sale.rooms_count;
  const hasAtMostOneRoom = rooms != null && Number.isFinite(rooms) && rooms >= 0 && rooms <= 1;
  return hasAtMostOneRoom && saleFamily(sale) === "apartment";
}

export function getRecordedSurface(sale: SurfaceSaleLike): number | null {
  return (
    positiveSurface(sale.app_surface_m2) ??
    positiveSurface(sale.habitable_surface_m2) ??
    positiveSurface(sale.carrez_surface_m2)
  );
}

export function getSaleSurface(sale: SurfaceSaleLike): SaleSurface {
  const recorded = getRecordedSurface(sale);
  if (recorded != null) {
    return {
      value: recorded,
      estimated: false,
      label: formatSurface(recorded),
      metricLabel: "Surface",
      kind: "recorded",
      helperText: null,
    };
  }

  const estimate = (kind: string): SaleSurface => ({
    value: STUDIO_ESTIMATED_SURFACE_M2,
    estimated: true,
    label: estimatedSurfaceLabel(STUDIO_ESTIMATED_SURFACE_M2),
    metricLabel: "Surface estimée",
    kind: "estimated",
    helperText: `Surface provisoire retenue pour ${kind} sans surface publiée. À confirmer dans les pièces avant d'enchérir.`,
  });

  // Une surface retenue par la relecture n'est pas absente : rien ne la présume.
  if (!sale.surface_withheld && isStudioSale(sale)) return estimate("un studio");
  if (!sale.surface_withheld && isSingleRoomApartment(sale)) {
    return estimate("un appartement 1 pièce");
  }

  return {
    value: null,
    estimated: false,
    label: "—",
    metricLabel: "Surface",
    kind: "none",
    helperText: null,
  };
}

/**
 * Libellé écrit dans un enregistrement (instantané de rapport, inventaire de mission). La mise en
 * forme de l'écran (`label`) peut changer sans changer ce qui s'enregistre. Un rapport reforme le sien
 * à l'affichage (`reportSurfaceLabel`) ; l'inventaire d'une mission s'affiche tel qu'enregistré.
 */
export function storedSurfaceLabel({ value, estimated }: SaleSurface): string {
  if (value == null) return "—";
  return `${Math.round(value)} m²${estimated ? " estimés" : ""}`;
}

export function getMarketValuationSurfaces(sale: SurfaceSaleLike): MarketValuationSurfaces {
  const landSurfaceM2 = positiveSurface(sale.land_surface_m2);
  const landOnly = isLandOnlySurface(sale);
  const rawRecordedBuiltSurface = landOnly ? null : getRecordedSurface(sale);
  const recordedBuiltSurface =
    rawRecordedBuiltSurface != null && rawRecordedBuiltSurface >= MIN_DWELLING_SURFACE_M2
      ? rawRecordedBuiltSurface
      : null;
  const estimatedBuiltSurface =
    landOnly || recordedBuiltSurface || sale.surface_withheld ? null : estimateBuiltSurface(sale);
  return {
    builtSurfaceM2: recordedBuiltSurface ?? estimatedBuiltSurface?.value ?? null,
    landSurfaceM2: landSurfaceM2 ?? (landOnly ? positiveSurface(sale.app_surface_m2) : null),
    builtSurfaceEstimated: estimatedBuiltSurface != null,
    builtSurfaceAssumption: estimatedBuiltSurface?.assumption ?? null,
    builtSurfaceUncertaintyPct: estimatedBuiltSurface?.uncertaintyPct ?? null,
    surfaceKind: landOnly ? "land" : (sale.app_surface_kind ?? null),
    surfaceScope: landOnly ? "land" : (sale.surface_scope ?? null),
  };
}

/** Bornes d'une surface saisie par l'utilisateur (« Surface lue dans les pièces »), en m². */
export const MAX_ENTERED_SURFACE_M2 = 10_000;

/**
 * Surface saisie par l'utilisateur, si elle est admise : un nombre fini, strictement positif et d'au
 * plus `MAX_ENTERED_SURFACE_M2`. Sinon `null` (la valeur est ignorée).
 */
export function validEnteredSurface(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 && value <= MAX_ENTERED_SURFACE_M2
    ? value
    : null;
}

/**
 * L'annonce ne publie pas la surface bâtie (absente, ou seulement estimée d'après le type et les
 * pièces) : une surface lue par l'utilisateur dans les pièces du dossier peut la remplacer dans SON
 * calcul. Jamais pour un terrain nu, dont la valeur ne repose pas sur une surface bâtie.
 */
export function acceptsEnteredBuiltSurface(sale: SurfaceSaleLike): boolean {
  const gap = builtSurfaceGap(sale);
  return gap !== null && gap !== "land";
}

/**
 * Pourquoi l'annonce ne donne pas de surface bâtie utilisable ; `null` quand elle en publie une. `land` :
 * un terrain nu n'en a pas. `too_small` : publiée, mais sous `MIN_DWELLING_SURFACE_M2`.
 */
export type BuiltSurfaceGap = "land" | "too_small" | "missing";

export function builtSurfaceGap(sale: SurfaceSaleLike): BuiltSurfaceGap | null {
  if (isLandOnlySurface(sale)) return "land";
  if (publishedBuiltSurface(sale) != null) return null;
  return getRecordedSurface(sale) != null ? "too_small" : "missing";
}

/**
 * La surface bâtie que l'annonce publie : la seule sur laquelle un plafond est calculé, avec celle que
 * l'utilisateur saisit. Une surface provisoire (`builtSurfaceEstimated`) n'en est pas une.
 */
export function publishedBuiltSurface(sale: SurfaceSaleLike): number | null {
  const { builtSurfaceM2, builtSurfaceEstimated } = getMarketValuationSurfaces(sale);
  return builtSurfaceEstimated ? null : builtSurfaceM2;
}

function estimateBuiltSurface(
  sale: SurfaceSaleLike,
): { value: number; assumption: string; uncertaintyPct: number } | null {
  const family = saleFamily(sale);
  // Seuls un appartement ou une maison s'estiment par le nombre de pièces : un immeuble entier, un
  // local, un lot mixte, un parking ou un bien « autre » n'ont pas de barème.
  if (family !== "apartment" && family !== "house") return null;
  const apartment = family === "apartment";

  const rooms =
    positiveSurface(sale.rooms_count) ??
    (positiveSurface(sale.bedrooms_count) != null
      ? positiveSurface(sale.bedrooms_count)! + 1
      : null);
  if (rooms == null) {
    if (isStudioSale(sale)) {
      return {
        value: STUDIO_ESTIMATED_SURFACE_M2,
        assumption: "surface provisoire de 20 m² retenue pour un studio sans surface publiée",
        uncertaintyPct: 20,
      };
    }
    const value = apartment ? 50 : 100;
    return {
      value,
      assumption: `surface provisoire de ${value} m² retenue faute de surface et de nombre de pièces publiés`,
      uncertaintyPct: 45,
    };
  }

  const roundedRooms = Math.max(1, Math.round(rooms));
  const value = apartment
    ? [20, 42, 62, 82, 105][Math.min(4, roundedRooms - 1)] + Math.max(0, roundedRooms - 5) * 20
    : [45, 60, 80, 100, 120][Math.min(4, roundedRooms - 1)] + Math.max(0, roundedRooms - 5) * 22;
  return {
    value,
    assumption: `surface provisoire de ${value} m² estimée à partir de ${roundedRooms} pièce${roundedRooms > 1 ? "s" : ""}`,
    uncertaintyPct: apartment ? 25 : 30,
  };
}

export function getDisplaySurface(sale: SurfaceSaleLike): SaleSurface {
  if (isLandOnlySurface(sale)) {
    const land = positiveSurface(sale.land_surface_m2) ?? positiveSurface(sale.app_surface_m2);
    if (land != null) {
      return {
        value: land,
        estimated: false,
        label: formatSurface(land),
        metricLabel: "Terrain",
        kind: "land",
        helperText:
          "Surface terrain ou cadastrale connue. Elle n'est pas utilisée comme surface habitable pour le prix au m².",
      };
    }
  }

  const primary = getSaleSurface(sale);
  if (primary.value != null) return primary;

  const land = positiveSurface(sale.land_surface_m2);
  if (land != null) {
    return {
      value: land,
      estimated: false,
      label: formatSurface(land),
      metricLabel: "Terrain",
      kind: "land",
      helperText:
        "Surface terrain ou cadastrale connue. Elle n'est pas utilisée comme surface habitable pour le prix au m².",
    };
  }

  return primary;
}

// Terrain nu : uniquement d'après le type, le genre de surface ou la portée de la surface, jamais
// d'après le titre. Un bien typé maison ou appartement n'est pas un terrain nu à cause d'un
// libellé du type « maison avec terrain » : sa surface bâtie reste exploitable.
function isLandOnlySurface(sale: SurfaceSaleLike): boolean {
  const appKind = sale.app_surface_kind?.trim().toLocaleLowerCase("fr-FR");
  const scope = sale.surface_scope?.trim().toLocaleLowerCase("fr-FR");
  if (appKind === "land" || scope === "land") return true;
  return propertyFamily(sale.property_type) === "land";
}
