import { activeMinYield } from "@/lib/min-yield";
import { validCalendarDay } from "@/lib/calendar-day";
import { useSearchParams } from "next/navigation";
import type { DpeClass } from "@/lib/dpe";
import {
  formatNumericInput,
  numericInputError,
  parseNumericInput,
  type NumericKind,
} from "@/lib/parse-numeric-input";
import type { AuctionSale } from "@/lib/types";
import { summarizeSalesSample, type SalesSampleSummary } from "@/lib/sales-statistics-summary";
import { resultsViewOf, type ResultsView } from "@/lib/search/results-view";
import { MAX_PRICE_EUR, type SalesSearchParams } from "@/lib/search/search-url-state";
import { parseSaleType, type SaleTypeFilter } from "@/lib/sale-types";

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
 * d'avant la frappe, même si un début de cette frappe a déjà été appliqué. `current` donne ce que les
 * champs ne portent pas (tri, carte, nombre de résultats) et les bornes à garder tant que celles des
 * champs sont inversées.
 */
export function draftToSearch(draft: SearchDraft, current: SalesSearchParams): SalesSearchParams {
  const kept = (field: DraftNumberField) =>
    draftNumber(
      draftNumberError(draft, field)
        ? { ...draft, [field]: draft.beforeTyping?.[field] ?? "" }
        : draft,
      field,
    );
  const dates = orderedRange(
    [validCalendarDay(draft.minSaleDate), validCalendarDay(draft.maxSaleDate)],
    [current.minSaleDate, current.maxSaleDate],
  );
  const price = orderedRange(
    [kept("minPrice"), kept("maxPrice")],
    [current.minPrice, current.maxPrice],
  );
  const surface = orderedRange(
    [kept("minSqft"), kept("maxSqft")],
    [current.minSqft, current.maxSqft],
  );
  return {
    minSaleDate: dates[0],
    maxSaleDate: dates[1],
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
    minPrice: price[0],
    maxPrice: price[1],
    minBeds: kept("minBeds"),
    minBaths: kept("minBaths"),
    minSqft: surface[0],
    maxSqft: surface[1],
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

type Range<T> = readonly [min: T | undefined, max: T | undefined];

function isInverted<T extends string | number>([min, max]: Range<T>): boolean {
  return min != null && max != null && min > max;
}

function orderedRange<T extends string | number>(range: Range<T>, fallback: Range<T>): Range<T> {
  return isInverted(range) ? fallback : range;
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

/** Une saisie au moins est refusée : la recherche garde un critère que les champs ne montrent plus. */
export function hasRefusedEntry(draft: SearchDraft): boolean {
  return (
    saleDatesError(draft) != null ||
    (Object.keys(DRAFT_NUMBER_KINDS) as DraftNumberField[]).some(
      (field) => (draftNumberError(draft, field) ?? draftRangeError(draft, field)) != null,
    )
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

const DRAFT_NUMBER_RANGES: readonly {
  min: DraftNumberField;
  max: DraftNumberField;
  inverted: string;
}[] = [
  { min: "minPrice", max: "maxPrice", inverted: "La mise à prix minimum dépasse le maximum" },
  { min: "minSqft", max: "maxSqft", inverted: "La surface minimum dépasse le maximum" },
];

const rangeOf = (field: DraftNumberField) =>
  DRAFT_NUMBER_RANGES.find(({ min, max }) => field === min || field === max);

/** Vrai pour les deux bornes d'une même fourchette. */
export function inSameRange(a: DraftNumberField, b: DraftNumberField): boolean {
  const range = rangeOf(a);
  return range !== undefined && range === rangeOf(b);
}

/** Message quand le minimum saisi de la fourchette de ce champ dépasse son maximum, sinon `null`. */
export function draftRangeError(draft: SearchDraft, field: DraftNumberField): string | null {
  const range = rangeOf(field);
  return range && isInverted([draftNumber(draft, range.min), draftNumber(draft, range.max)])
    ? range.inverted
    : null;
}

/** Ce qu'il faut dire des dates de vente saisies (année incomplète, dates inversées), sinon `null`. */
export function saleDatesError(
  draft: Pick<SearchDraft, "minSaleDate" | "maxSaleDate">,
): string | null {
  const entered = [draft.minSaleDate, draft.maxSaleDate];
  if (entered.some((day) => day && !validCalendarDay(day))) {
    return "Écrivez les quatre chiffres de l’année";
  }
  return isInverted([draft.minSaleDate || undefined, draft.maxSaleDate || undefined])
    ? "La date de début dépasse la date de fin"
    : null;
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
