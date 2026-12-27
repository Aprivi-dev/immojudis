import { activeMinYield } from "@/lib/min-yield";
import { validCalendarDay } from "@/lib/calendar-day";
import { useSearchParams } from "next/navigation";
import { DPE_CLASSES, type DpeClass } from "@/lib/dpe";
import { propertyTypeLabel } from "@/lib/format";
import { geocodeAddress, type GeoPoint } from "@/lib/geo";
import {
  formatNumericInput,
  numericInputError,
  parseNumericInput,
  type NumericKind,
} from "@/lib/parse-numeric-input";
import type { AuctionSale } from "@/lib/types";
import type { WatchedZoneInput } from "@/lib/watched-zones";
import { summarizeSalesSample, type SalesSampleSummary } from "@/lib/sales-statistics-summary";
import { compactPrice } from "@/lib/search/search-filters";
import { resultsViewOf, type ResultsView } from "@/lib/search/results-view";
import { MAX_PRICE_EUR, type SalesSearchParams } from "@/lib/search/search-url-state";
import { parseSaleType, saleTypeFilterLabel, type SaleTypeFilter } from "@/lib/sale-types";

export type SearchDraft = {
  minSaleDate: string;
  maxSaleDate: string;
  saleType: SaleTypeFilter | "";
  city: string;
  department: string;
  tribunal: string;
  query: string;
  minPrice: string;
  maxPrice: string;
  minBeds: string;
  minBaths: string;
  minSqft: string;
  maxSqft: string;
  homeTypes: string[];
  status: string[];
  keywords: string;
  occupancy: string;
  dpeClasses: string[];
  minScore: string;
  maxPricePerM2: string;
  minYield: string;
  minMarketDiscount: string;
  houseWithLand: boolean;
  aroundAddress: string;
  aroundRadius: string;
  yearBuilt: string;
  openHouse: boolean;
  belowRange: boolean;
  noPointsToVerify: boolean;
  pepite: boolean;
  visitSoon: boolean;
  /** Ce que chaque critère chiffré disait avant la frappe : rendu quand la saisie est illisible. */
  beforeTyping?: Partial<Record<DraftNumberField, string>>;
};

export type SearchStatistics = {
  medianPrice: number | null;
  medianPricePerM2: number | null;
  averageScore: number | null;
  dpeCounts: Record<DpeClass, number>;
  dpeKnownCount: number;
};

export function searchToDraft(search: SalesSearchParams): SearchDraft {
  return {
    minSaleDate: search.minSaleDate ?? "",
    maxSaleDate: search.maxSaleDate ?? "",
    saleType: search.saleType ?? "",
    city: search.city ?? "",
    department: search.department ?? "",
    tribunal: search.tribunal ?? "",
    query: search.query ?? "",
    minPrice: formatNumericInput(search.minPrice),
    maxPrice: formatNumericInput(search.maxPrice),
    minBeds: formatNumericInput(search.minBeds),
    minBaths: formatNumericInput(search.minBaths),
    minSqft: formatNumericInput(search.minSqft),
    maxSqft: formatNumericInput(search.maxSqft),
    homeTypes: search.homeTypes ?? [],
    status: search.status ?? [],
    keywords: search.keywords ?? "",
    occupancy: search.occupancy ?? "",
    dpeClasses: search.dpeClasses ?? [],
    minScore: formatNumericInput(search.minScore),
    maxPricePerM2: formatNumericInput(search.maxPricePerM2),
    minYield: formatNumericInput(search.minYield),
    minMarketDiscount: formatNumericInput(search.minMarketDiscount),
    houseWithLand: Boolean(search.houseWithLand),
    aroundAddress: search.aroundAddress ?? "",
    aroundRadius: formatNumericInput(search.aroundRadius),
    yearBuilt: formatNumericInput(search.yearBuilt),
    openHouse: Boolean(search.openHouse),
    belowRange: Boolean(search.belowRange),
    noPointsToVerify: Boolean(search.noPointsToVerify),
    pepite: Boolean(search.pepite),
    visitSoon: Boolean(search.visitSoon),
  };
}

export function emptySearchDraft(): SearchDraft {
  return {
    minSaleDate: "",
    maxSaleDate: "",
    saleType: "",
    city: "",
    department: "",
    tribunal: "",
    query: "",
    minPrice: "",
    maxPrice: "",
    minBeds: "",
    minBaths: "",
    minSqft: "",
    maxSqft: "",
    homeTypes: [],
    status: [],
    keywords: "",
    occupancy: "",
    dpeClasses: [],
    minScore: "",
    maxPricePerM2: "",
    minYield: "",
    minMarketDiscount: "",
    houseWithLand: false,
    aroundAddress: "",
    aroundRadius: "",
    yearBuilt: "",
    openHouse: false,
    belowRange: false,
    noPointsToVerify: false,
    pepite: false,
    visitSoon: false,
  };
}

/**
 * Critères de l'adresse pour les champs affichés. Une saisie illisible ou hors limites rend le critère
 * d'avant la frappe, même si un début de cette frappe a déjà été appliqué. `current` ne donne que ce
 * que les champs ne portent pas : tri, carte et nombre de résultats.
 */
export function draftToSearch(draft: SearchDraft, current: SalesSearchParams): SalesSearchParams {
  const kept = (field: DraftNumberField) =>
    draftNumber(
      draftNumberError(draft, field)
        ? { ...draft, [field]: draft.beforeTyping?.[field] ?? "" }
        : draft,
      field,
    );
  return {
    minSaleDate: validCalendarDay(draft.minSaleDate),
    maxSaleDate: validCalendarDay(draft.maxSaleDate),
    saleType: parseSaleType(draft.saleType),
    sort: current.sort,
    viewport: current.viewport,
    limit: current.limit,
    map: current.map,
    searchAsMove: current.searchAsMove,
    city: cleanString(draft.city),
    department: cleanString(draft.department),
    tribunal: cleanString(draft.tribunal),
    query: cleanString(draft.query),
    minPrice: kept("minPrice"),
    maxPrice: kept("maxPrice"),
    minBeds: kept("minBeds"),
    minBaths: kept("minBaths"),
    minSqft: kept("minSqft"),
    maxSqft: kept("maxSqft"),
    homeTypes: draft.homeTypes.length ? draft.homeTypes : undefined,
    status: draft.status.length ? draft.status : undefined,
    keywords: cleanString(draft.keywords),
    occupancy: cleanString(draft.occupancy),
    dpeClasses: draft.dpeClasses.length ? draft.dpeClasses : undefined,
    minScore: kept("minScore"),
    maxPricePerM2: kept("maxPricePerM2"),
    minYield: activeMinYield(kept("minYield")) ?? undefined,
    minMarketDiscount: kept("minMarketDiscount"),
    houseWithLand: draft.houseWithLand || undefined,
    aroundAddress: cleanString(draft.aroundAddress),
    // Le rayon n'a de sens qu'autour d'une adresse : seul, il ne serait qu'un paramètre orphelin.
    aroundRadius: cleanString(draft.aroundAddress) ? kept("aroundRadius") : undefined,
    yearBuilt: kept("yearBuilt"),
    openHouse: draft.openHouse || undefined,
    belowRange: draft.belowRange || undefined,
    noPointsToVerify: draft.noPointsToVerify || undefined,
    pepite: draft.pepite || undefined,
    visitSoon: draft.visitSoon || undefined,
  };
}

/** Écriture dans l'historique du navigateur : une nouvelle entrée, ou le remplacement de l'actuelle. */
export type HistoryMode = "push" | "replace";

/**
 * Critères qui se choisissent d'un geste (bouton, case, liste, date, lieu validé) : changer l'un
 * d'eux est une étape que « Retour » doit pouvoir défaire. Tous les autres se tapent : chaque frappe
 * remplace l'adresse sans empiler d'entrée.
 */
const CHOSEN_DRAFT_KEYS: ReadonlySet<keyof SearchDraft> = new Set([
  "saleType",
  "homeTypes",
  "status",
  "dpeClasses",
  "houseWithLand",
  "openHouse",
  "belowRange",
  "noPointsToVerify",
  "pepite",
  "visitSoon",
  "occupancy",
  "minSaleDate",
  "maxSaleDate",
  "city",
  "query",
]);

/**
 * Mode d'écriture de l'adresse pour le passage de `previous` à `next` : « push » quand seuls des
 * critères choisis ont changé, « replace » dès qu'un critère saisi a changé (ou rien).
 */
export function historyModeForDraftChange(previous: SearchDraft, next: SearchDraft): HistoryMode {
  const changed = (Object.keys(next) as Array<keyof SearchDraft>).filter(
    (key) => key !== "beforeTyping" && JSON.stringify(previous[key]) !== JSON.stringify(next[key]),
  );
  return changed.length > 0 && changed.every((key) => CHOSEN_DRAFT_KEYS.has(key))
    ? "push"
    : "replace";
}

/** Nature de chaque critère chiffré, qui décide de la lecture de « 1.500 ». */
const DRAFT_NUMBER_KINDS = {
  minPrice: "amount",
  maxPrice: "amount",
  maxPricePerM2: "amount",
  minSqft: "surface",
  maxSqft: "surface",
  minBeds: "rate",
  minBaths: "rate",
  minScore: "rate",
  minYield: "rate",
  minMarketDiscount: "rate",
  aroundRadius: "rate",
  yearBuilt: "rate",
} as const satisfies Partial<Record<keyof SearchDraft, NumericKind>>;

export type DraftNumberField = keyof typeof DRAFT_NUMBER_KINDS;

/** Le brouillon après une frappe ; `starting` : la première dans ce champ depuis qu'on y est entré. */
export function typeDraftNumber(
  draft: SearchDraft,
  field: DraftNumberField,
  text: string,
  starting: boolean,
): SearchDraft {
  const keepsBefore = !starting || draftNumberError(draft, field) != null;
  const before = (keepsBefore ? draft.beforeTyping?.[field] : undefined) ?? draft[field];
  return { ...draft, [field]: text, beforeTyping: { ...draft.beforeTyping, [field]: before } };
}

/** Ce qu'il faut dire d'un critère chiffré illisible ou hors limites, sinon `null`. */
export function draftNumberError(
  draft: Pick<SearchDraft, DraftNumberField>,
  field: DraftNumberField,
): string | null {
  const kind = DRAFT_NUMBER_KINDS[field];
  return numericInputError(
    draft[field],
    kind,
    kind === "amount" ? { max: MAX_PRICE_EUR, unit: "€" } : { max: Number.MAX_SAFE_INTEGER },
  );
}

/** Un critère chiffré au moins est refusé : la recherche garde sa valeur d'avant la frappe. */
export function hasRefusedNumber(draft: SearchDraft): boolean {
  return (Object.keys(DRAFT_NUMBER_KINDS) as DraftNumberField[]).some(
    (field) => draftNumberError(draft, field) != null,
  );
}

/** Critère chiffré saisi ; un montant est arrondi à l'euro. `undefined` : vide ou refusé. */
export function draftNumber<F extends DraftNumberField>(
  draft: Pick<SearchDraft, F>,
  field: F,
): number | undefined {
  const kind = DRAFT_NUMBER_KINDS[field];
  const value = parseNumericInput(draft[field], kind);
  if (value == null || value < 0) return undefined;
  return kind === "amount" ? Math.round(value) : value;
}

const MIN_PRICE_ABOVE_MAX_MESSAGE = "La mise à prix minimum dépasse le maximum";

/** Message à afficher quand la mise à prix minimum saisie dépasse le maximum, sinon `null`. */
export function priceRangeError(draft: Pick<SearchDraft, "minPrice" | "maxPrice">): string | null {
  const min = draftNumber(draft, "minPrice");
  const max = draftNumber(draft, "maxPrice");
  return min != null && max != null && min > max ? MIN_PRICE_ABOVE_MAX_MESSAGE : null;
}

const MIN_SURFACE_ABOVE_MAX_MESSAGE = "La surface minimum dépasse le maximum";

/** Message à afficher quand la surface minimum saisie dépasse le maximum, sinon `null`. */
export function surfaceRangeError(draft: Pick<SearchDraft, "minSqft" | "maxSqft">): string | null {
  const min = draftNumber(draft, "minSqft");
  const max = draftNumber(draft, "maxSqft");
  return min != null && max != null && min > max ? MIN_SURFACE_ABOVE_MAX_MESSAGE : null;
}

function cleanString(value: string) {
  return value.trim() || undefined;
}

export function toggleValue(values: string[], value: string) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

/** Le résumé de la page affichée, par la même règle que les statistiques du serveur. */
export function buildSearchStatistics(sales: AuctionSale[]): SearchStatistics {
  return searchStatisticsFromServer(summarizeSalesSample(sales));
}

export function searchStatisticsFromServer(summary: SalesSampleSummary): SearchStatistics {
  return {
    medianPrice: summary.medianPriceEur,
    medianPricePerM2: summary.medianPricePerM2,
    averageScore: summary.averageInvestmentScore,
    dpeCounts: summary.dpeCounts,
    dpeKnownCount: summary.dpeKnownCount,
  };
}

/** Affichage des résultats (cartes, liste ou agenda) lu dans l'adresse courante, à côté des filtres. */
export function useResultsView(): ResultsView {
  return resultsViewOf(useSearchParams());
}

/** La recherche que nomme une alerte : son lieu est la ville, sinon le code postal, sinon le texte (une région). */
type NamedSearch = SalesSearchParams & { postalCode?: string };

/** Nom composé par le site pour une alerte sur cette recherche. */
export function buildAlertName(search: NamedSearch): string {
  return composeAlertName(search, search.maxPrice ? `≤ ${compactPrice(search.maxPrice)}` : null);
}

/**
 * Nom d'une alerte dont la mise à prix maximale passe à `maxPrice` : recomposé si le site l'avait composé pour
 * `search` (à n'importe quel montant : il a pu ne pas suivre un changement passé), inchangé si la personne l'a choisi.
 */
export function alertNameForMaxPrice(
  name: string,
  search: NamedSearch,
  maxPrice: number | null,
): string {
  const writtenPrice = /≤ [\d\s,]+ [kM]?€/.exec(name)?.[0] ?? null;
  // Le montant manque alors que l'alerte en a un : la personne l'a effacé.
  if (!writtenPrice && search.maxPrice) return name;
  return name === composeAlertName(search, writtenPrice)
    ? buildAlertName({ ...search, maxPrice: maxPrice ?? undefined })
    : name;
}

function composeAlertName(search: NamedSearch, price: string | null): string {
  const segments = [
    search.saleType ? saleTypeFilterLabel(search.saleType) : null,
    search.city ?? search.postalCode ?? search.query,
    search.tribunal,
    search.department ? `Dép. ${search.department}` : null,
    search.homeTypes?.length === 1 ? propertyTypeLabel(search.homeTypes[0]) : null,
    price,
    search.minYield ? `rendement brut à la mise à prix ≥ ${search.minYield}%` : null,
    search.dpeClasses?.length ? `DPE ${search.dpeClasses.join("/")}` : null,
  ].filter(Boolean);
  return segments.length > 0 ? `Recherche ${segments.join(" · ")}` : "Recherche Immojudis";
}

export async function watchedZoneInputFromSearch(
  search: SalesSearchParams & { postalCode?: string },
  center: GeoPoint | null,
): Promise<WatchedZoneInput | null> {
  const alertDefaults = alertDefaultsFromSearch(search);

  if (search.aroundAddress) {
    const point = center ?? (await geocodeAddress(search.aroundAddress));
    if (point) {
      return {
        name: clampZoneName(`Rayon ${point.label ?? search.aroundAddress}`),
        zoneKind: "radius",
        department: search.department ?? null,
        city: search.city ?? null,
        centerLat: point.lat,
        centerLng: point.lng,
        radiusKm: search.aroundRadius ?? 10,
        alertDefaults,
        isActive: true,
      };
    }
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
