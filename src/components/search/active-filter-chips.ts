import { validCalendarDay } from "@/lib/calendar-day";
import { formatNumericDate, occupancyLabel, propertyTypeLabel } from "@/lib/format";
import { compactPrice } from "@/lib/format/compact-price";
import { PEPITE_FILTER_LABEL } from "@/lib/pepite-copy";
import { saleTypeFilterLabel } from "@/lib/sale-types";
import { cityDepartmentConflict } from "@/lib/search/search-filters";
import type { SalesSearchParams } from "@/lib/search/search-url-state";
import { YIELD_CRITERIA_SCOPE_SHORT, yieldOccupancyConflict } from "@/lib/yield-criteria";
import type { SearchDraft } from "./search-page-state";

/** Un critère actif de la recherche, avec de quoi le retirer seul. */
export type ActiveFilterChip = {
  key: string;
  label: string;
  /**
   * À passer à `updateSearch` pour retirer ce critère, et lui seul ; un lieu retiré quitte aussi la
   * recherche par la carte (`LEAVE_MAP_SEARCH`).
   */
  clear: Partial<SalesSearchParams>;
  /** Pourquoi ce critère ne peut rien donner avec les autres : l'état « aucun résultat » le dit. */
  conflict?: string;
};

/**
 * Quitte la recherche qui suit la carte : la zone n'est plus un critère et « Rechercher en déplaçant
 * la carte » se coupe. Tout changement de lieu l'applique : sans cela, la zone d'avant continuerait
 * de limiter les résultats, quel que soit le lieu affiché.
 */
export const LEAVE_MAP_SEARCH: Readonly<Pick<SalesSearchParams, "viewport" | "searchAsMove">> = {
  viewport: undefined,
  searchAsMove: false,
};

/**
 * Les critères qui limitent la recherche à un lieu, et ce que retire chacun. En retirer ou en
 * changer un est un changement de lieu (`LEAVE_MAP_SEARCH` s'y ajoute, voir `placeChanged`) ; un
 * autre critère retiré laisse la recherche suivre la carte.
 */
const PLACE_CLEARS = {
  city: { city: undefined },
  department: { department: undefined },
  query: { query: undefined },
  tribunal: { tribunal: undefined },
  around: { aroundAddress: undefined, aroundRadius: undefined },
  // La zone de la carte elle-même : `LEAVE_MAP_SEARCH` suffit à la retirer.
  viewport: {},
} satisfies Record<string, Partial<SalesSearchParams>>;

function isPlaceKey(key: string): key is keyof typeof PLACE_CLEARS {
  return Object.hasOwn(PLACE_CLEARS, key);
}

/** Retire tout ce qui limite la recherche à un lieu : le reste des critères est conservé. */
export const WHOLE_FRANCE_PATCH: Partial<SalesSearchParams> = {
  ...Object.values(PLACE_CLEARS).reduce<Partial<SalesSearchParams>>(
    (patch, clear) => ({ ...patch, ...clear }),
    {},
  ),
  ...LEAVE_MAP_SEARCH,
};

export function hasGeographicFilter(search: SalesSearchParams): boolean {
  return activeFilterChips(search).some((chip) => isPlaceKey(chip.key));
}

/**
 * Le lieu de la recherche : les champs de chaque critère de lieu actif, tels que `PLACE_CLEARS` les
 * retire. Un rayon fait partie du lieu « autour de » (on retire l'un avec l'autre), mais seul, sans
 * adresse, il ne limite rien : pas de puce, donc pas de lieu.
 */
function placeOf(search: SalesSearchParams): string {
  return JSON.stringify(
    activeFilterChips(search).flatMap((chip) =>
      isPlaceKey(chip.key)
        ? (Object.keys(PLACE_CLEARS[chip.key]) as Array<keyof SalesSearchParams>).map((field) => [
            field,
            search[field],
          ])
        : [],
    ),
  );
}

/** Vrai quand `next` limite la recherche à un autre lieu que `previous` : elle quitte la carte. */
export function placeChanged(previous: SalesSearchParams, next: SalesSearchParams): boolean {
  return placeOf(previous) !== placeOf(next);
}

function range<T extends string | number>(
  min: T | undefined,
  max: T | undefined,
  format: (value: T) => string,
): string | null {
  if (min != null && max != null) return `${format(min)} à ${format(max)}`;
  if (min != null) return `dès ${format(min)}`;
  if (max != null) return `jusqu'à ${format(max)}`;
  return null;
}

/** « 01/03/2027 à 31/03/2027 », « dès 01/03/2027 »… ; `null` sans date choisie. */
export function saleDateRangeLabel(min: string | undefined, max: string | undefined) {
  return range(min || undefined, max || undefined, formatNumericDate);
}

/** Le même texte pour les dates en cours de saisie : une année incomplète n'y figure pas. */
export function draftDatesLabel({
  minSaleDate,
  maxSaleDate,
}: Pick<SearchDraft, "minSaleDate" | "maxSaleDate">): string | null {
  const min = validCalendarDay(minSaleDate);
  const max = validCalendarDay(maxSaleDate);
  return min && max && min > max ? "Dates à corriger" : saleDateRangeLabel(min, max);
}

/**
 * Les critères actifs sous forme de puces retirables, pour l'état « aucun résultat » : la
 * personne voit ce qui l'empêche de trouver une vente et le retire en un geste. Le tri, la
 * pagination, la mise en page et la carte ne sont pas des critères.
 */
export function activeFilterChips(search: SalesSearchParams): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = [];
  const add = (
    key: string,
    label: string | null | undefined,
    clear: Partial<SalesSearchParams>,
    conflict?: string | null,
  ) => {
    if (label) chips.push({ key, label, clear, ...(conflict ? { conflict } : {}) });
  };
  const addPlace = (
    key: keyof typeof PLACE_CLEARS,
    label: string | null | undefined,
    conflict?: string | null,
  ) => add(key, label, { ...PLACE_CLEARS[key], ...LEAVE_MAP_SEARCH }, conflict);
  const euros = (value: number) => compactPrice(value);
  const plain = (value: number) => value.toLocaleString("fr-FR");

  addPlace("city", search.city);
  addPlace(
    "department",
    search.department && `Département ${search.department}`,
    cityDepartmentConflict(search),
  );
  addPlace("query", search.query);
  addPlace("tribunal", search.tribunal && `Tribunal ${search.tribunal}`);
  add("saleType", search.saleType ? saleTypeFilterLabel(search.saleType) : null, {
    saleType: undefined,
  });
  add("homeTypes", search.homeTypes?.map((type) => propertyTypeLabel(type)).join(", "), {
    homeTypes: undefined,
  });
  const price = range(search.minPrice, search.maxPrice, euros);
  add("price", price && `Mise à prix ${price}`, { minPrice: undefined, maxPrice: undefined });
  const surface = range(search.minSqft, search.maxSqft, (value) => `${plain(value)} m²`);
  add("surface", surface && `Surface ${surface}`, { minSqft: undefined, maxSqft: undefined });
  add("minBeds", search.minBeds != null ? `${plain(search.minBeds)} chambres min.` : null, {
    minBeds: undefined,
  });
  add(
    "minBaths",
    search.minBaths != null ? `${plain(search.minBaths)} salles de bain min.` : null,
    {
      minBaths: undefined,
    },
  );
  const dates = saleDateRangeLabel(search.minSaleDate, search.maxSaleDate);
  add("saleDate", dates && `Vente ${dates}`, { minSaleDate: undefined, maxSaleDate: undefined });
  add("occupancy", search.occupancy && `Occupation : ${occupancyLabel(search.occupancy)}`, {
    occupancy: undefined,
  });
  add("keywords", search.keywords && `« ${search.keywords} »`, { keywords: undefined });
  add("dpe", search.dpeClasses?.length ? `DPE ${search.dpeClasses.join("/")}` : null, {
    dpeClasses: undefined,
  });
  add(
    "minScore",
    search.minScore != null ? `Score d’investissement ≥ ${plain(search.minScore)}` : null,
    {
      minScore: undefined,
    },
  );
  add(
    "maxPricePerM2",
    search.maxPricePerM2 != null ? `≤ ${plain(search.maxPricePerM2)}\u00a0€/m²` : null,
    { maxPricePerM2: undefined },
  );
  add(
    "minYield",
    search.minYield != null
      ? `Rendement brut à la mise à prix ≥ ${plain(search.minYield)} %, ${YIELD_CRITERIA_SCOPE_SHORT}`
      : null,
    {
      minYield: undefined,
    },
    yieldOccupancyConflict(search.minYield, search.occupancy),
  );
  add(
    "minMarketDiscount",
    search.minMarketDiscount != null
      ? `≥ ${plain(search.minMarketDiscount)} % sous la valeur estimée`
      : null,
    { minMarketDiscount: undefined },
  );
  add("houseWithLand", search.houseWithLand ? "Maison avec terrain" : null, {
    houseWithLand: undefined,
  });
  addPlace(
    "around",
    search.aroundAddress &&
      `Autour de ${search.aroundAddress}${search.aroundRadius != null ? ` (${plain(search.aroundRadius)} km)` : ""}`,
  );
  add("yearBuilt", search.yearBuilt != null ? `Construit en ${search.yearBuilt}` : null, {
    yearBuilt: undefined,
  });
  add("openHouse", search.openHouse ? "Visites programmées" : null, { openHouse: undefined });
  add(
    "belowRange",
    search.belowRange ? "Mise à prix sous la fourchette des ventes comparables" : null,
    { belowRange: undefined },
  );
  add("noPointsToVerify", search.noPointsToVerify ? "Sans point à vérifier" : null, {
    noPointsToVerify: undefined,
  });
  add("pepite", search.pepite ? PEPITE_FILTER_LABEL : null, { pepite: undefined });
  add("visitSoon", search.visitSoon ? "Visite dans les 7 jours" : null, {
    visitSoon: undefined,
  });
  addPlace("viewport", search.viewport ? "Zone de la carte" : null);
  add(
    "transactionType",
    search.transactionType && search.transactionType !== "for_sale"
      ? search.transactionType === "sold"
        ? "Ventes passées"
        : "Locations"
      : null,
    { transactionType: undefined },
  );
  return chips;
}
