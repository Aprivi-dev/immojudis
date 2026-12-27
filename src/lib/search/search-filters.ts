import type { AuctionSale, SaleFilters, SortKey } from "@/lib/types";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { saleVenueMatchesType } from "@/lib/sale-types";
import {
  currentDepartments,
  splitWrittenArrondissement,
  splitWrittenDepartment,
} from "@/lib/department-code";
import { dpeMatches, extractDpe } from "@/lib/dpe";
import { listingVisits, saleHasVisitSoon } from "@/lib/sale-listing";
import { isPastDueDate, saleDueDate } from "@/lib/sale-window";
import { getSaleSurface } from "@/lib/surface";
import { occupancyLabel, propertyTypeLabel } from "@/lib/format/property-labels";
import { OPEN_SALE_STATUSES } from "@/lib/listing-evidence";
import { currentFilterValue } from "@/lib/legacy-filter-values";
import {
  isOccupiedOccupancyStatus,
  occupancyClass,
  type OccupancyClass,
} from "@/lib/occupancy-status";
import { isHouseWithLand, matchesPropertyTypeFilter } from "@/lib/property-type-family";
import { estimateSaleGrossYieldPct, haversineKm, salePricePerM2, type GeoPoint } from "@/lib/geo";
import type { RentLookup } from "@/lib/rent-reference";
import {
  matchesFrenchGeoSearch,
  matchesFrenchSearchText,
  resolveFrenchGeoSearch,
  placeFromSearchText,
  type SearchTextPlace,
} from "./french-geo-search";
import { pointsToVerify } from "./points-to-verify";
import type { SalesSearchParams, SearchSortKey, ViewportBounds } from "./search-url-state";

export const DEFAULT_SEARCH_LIMIT = 24;
export const MAX_MAP_RESULTS = 10_000;

/**
 * Options du filtre « Type de bien » : des codes de `auction_sales.property_type`
 * (`matchesPropertyTypeFilter`).
 */
export const HOME_TYPE_OPTIONS = (
  ["house", "apartment", "building", "land", "commercial", "parking"] as const
).map((value) => ({ label: propertyTypeLabel(value), value }));

/** Options du filtre « Occupation » : les classes d'occupation (`matchesOccupancyFilter`). */
export const OCCUPANCY_OPTIONS = (["vacant", "occupied", "rented"] satisfies OccupancyClass[]).map(
  (value) => ({ label: occupancyLabel(value), value }),
);

export const STATUS_OPTIONS = [{ label: "À venir", value: "upcoming" }] as const;

/**
 * Recherche du catalogue lue dans son adresse (après `validateSalesSearch`) : les anciennes valeurs
 * des filtres « Type de bien » et « Occupation » d'une adresse partagée sont lues par
 * `currentFilterValue`, et une occupation sans classe est ignorée. Pas dans `validateSalesSearch`,
 * dont le module est chargé par toutes les pages (alerte en attente) : la table ne pèse que sur le
 * catalogue.
 */
export function catalogueSearch(search: SalesSearchParams): SalesSearchParams {
  const occupancy = search.occupancy && occupancyClass(currentFilterValue(search.occupancy));
  return {
    ...search,
    homeTypes: search.homeTypes && [...new Set(search.homeTypes.map(currentFilterValue))],
    occupancy: occupancy || undefined,
  };
}

/**
 * Filtres « Mise à prix sous la fourchette » et « Sans point à vérifier » (point 71). Le texte du premier
 * dit ce qu'il ne couvre pas : seulement les ventes dont l'estimation est assez fiable (la porte de la bande
 * publique), et jamais un bien occupé. Celui du second ne promet pas plus que la pastille : la liste est
 * celle que l'annonce laisse ouverte, pas tout ce qui reste à contrôler (`POINTS_TO_VERIFY_NOTE`).
 */
export const BELOW_RANGE_FILTER_LABEL = "Mise à prix sous la fourchette des ventes comparables";
/** Ces deux filtres ne sont pas des critères d'alerte (voir `unfollowedAlertCriteria`) : on le dit. */
export const FILTER_NOT_IN_ALERT_NOTE = "Ce filtre n’est pas inclus dans l’alerte.";
export const BELOW_RANGE_FILTER_HINT = `Ne couvre que les ventes dont l’estimation est assez fiable, et jamais un bien occupé. Une vente absente de cette liste n’est pas forcément au-dessus de la fourchette. ${FILTER_NOT_IN_ALERT_NOTE}`;
export const NO_POINTS_TO_VERIFY_FILTER_LABEL = "Sans point à vérifier";
export const NO_POINTS_TO_VERIFY_FILTER_HINT = `Annonces qui ne laissent aucun point ouvert (surface, occupation, date, type de vente). Cela ne garantit pas qu’il n’y a rien à vérifier. ${FILTER_NOT_IN_ALERT_NOTE}`;

export const SORT_OPTIONS: Array<{ label: string; value: SearchSortKey }> = [
  { label: "Mieux renseignées d’abord", value: "relevance" },
  { label: "Score d’investissement", value: "score_desc" },
  { label: "Date de vente croissante", value: "sale_date_asc" },
  { label: "Prix décroissant", value: "price_desc" },
  { label: "Prix croissant", value: "price_asc" },
  { label: "Date de vente décroissante", value: "newest" },
  { label: "Surface", value: "sqft_desc" },
  { label: "Nombre de chambres", value: "beds_desc" },
  { label: "Distance", value: "distance" },
];

/**
 * Tri de données d'une option de tri de l'URL. « Mieux renseignées d’abord » (défaut) classe par complétude
 * de l'annonce, puis par date de vente (voir `listing-completeness-ranking.ts`). Le score
 * d'investissement n'est honoré que si l'appelant est sûr que l'offre l'autorise ; sinon on
 * retombe sur le tri par défaut.
 */
export function dataSortFromSearch(
  sort: SearchSortKey | undefined,
  options: { allowInvestmentScore?: boolean } = {},
): SortKey {
  switch (sort) {
    case "price_desc":
      return "price_desc";
    case "price_asc":
      return "price_asc";
    case "sale_date_asc":
      return "date_asc";
    case "newest":
      return "date_desc";
    case "sqft_desc":
      return "surface_desc";
    case "beds_desc":
      return "beds_desc";
    case "score_desc":
      return options.allowInvestmentScore ? "score_desc" : "completeness_desc";
    case "distance":
    case "relevance":
    default:
      return "completeness_desc";
  }
}

/** Ce qui décide des tris que la liste sait appliquer. */
type SearchSortContext = {
  /** Offre Analyse : le score d'investissement n'est calculé ni exposé ailleurs. */
  allowInvestmentScore?: boolean;
  /** Aperçu public : sa lecture ne sait trier ni par chambres ni par distance. */
  preview?: boolean;
  /** Une adresse de référence est connue : la distance se mesure. */
  hasCenter?: boolean;
};

/**
 * La liste applique ce tri dans ce contexte. Le menu « Tri » cache les autres, sauf celui qu'une adresse
 * suffirait à rendre applicable (« Distance », grisée).
 */
export function searchSortApplies(sort: SearchSortKey, context: SearchSortContext): boolean {
  if (sort === "score_desc") return context.allowInvestmentScore === true;
  if (sort === "beds_desc") return !context.preview;
  if (sort === "distance") return context.hasCenter === true && !context.preview;
  return true;
}

/**
 * Tri affiché (menu « Tri », en-têtes du tableau) : celui que la liste applique, sinon
 * « Mieux renseignées d’abord » (option réservée à Analyse arrivée par l'URL, chambres ou distance en
 * aperçu public, distance sans adresse).
 */
export function visibleSearchSort(
  sort: SearchSortKey | undefined,
  context: SearchSortContext = {},
): SearchSortKey {
  return sort && searchSortApplies(sort, context) ? sort : "relevance";
}

export function dataFiltersFromSearch(search: SalesSearchParams): SaleFilters {
  const queryScope = resolveFrenchGeoSearch(search.query);
  const departmentScope = resolveFrenchGeoSearch(search.department);
  const explicitDepartments =
    departmentScope.kind === "department" || departmentScope.kind === "region"
      ? departmentScope.departments
      : undefined;
  const queryDepartments =
    queryScope.kind === "department" || queryScope.kind === "region"
      ? queryScope.departments
      : undefined;
  const written = splitWrittenDepartment(search.city ?? "");
  const typedPostalCode = queryScope.kind === "postal_code" ? queryScope.postalCode : undefined;
  const readArrondissement = splitWrittenArrondissement(search.city ?? "");
  // Un autre code postal cherché en plus : la ville reste telle quelle, et aucune vente ne répond aux deux.
  const arrondissement =
    typedPostalCode && typedPostalCode !== readArrondissement?.postalCode
      ? null
      : readArrondissement;
  const departments = intersectDepartmentScopes(
    intersectDepartmentScopes(
      explicitDepartments,
      written.department ? currentDepartments(written.department) : undefined,
    ),
    queryDepartments,
  );
  const keywords =
    [queryScope.kind === "text" ? queryScope.text : undefined, search.keywords]
      .filter(Boolean)
      .join(" ") || undefined;

  return {
    min_sale_date: search.minSaleDate,
    max_sale_date: search.maxSaleDate,
    department:
      departmentScope.kind === "text" && search.department ? search.department : undefined,
    departments,
    city: arrondissement?.city ?? (written.city || undefined),
    postal_code: arrondissement?.postalCode ?? typedPostalCode,
    tribunal: search.tribunal,
    sale_venue_type: search.saleType,
    viewport: search.viewport,
    property_type: search.homeTypes?.length === 1 ? search.homeTypes[0] : undefined,
    property_types: search.homeTypes && search.homeTypes.length > 1 ? search.homeTypes : undefined,
    min_price: search.minPrice,
    max_price: search.maxPrice,
    min_surface: search.minSqft,
    max_surface: search.maxSqft,
    min_bedrooms: search.minBeds,
    min_bathrooms: search.minBaths,
    occupancy_status: search.occupancy,
    min_score: search.minScore,
    status_in: statusValuesForSearch(search),
    keywords,
  };
}

/**
 * Le département écrit après la ville et le filtre « Département » s'appliquent tous les deux. S'ils se
 * contredisent, aucune vente ne peut répondre : le dire, avec ce qu'il faut retirer.
 */
export function cityDepartmentConflict(search: SalesSearchParams): string | null {
  const { department } = splitWrittenDepartment(search.city ?? "");
  const chosen = resolveFrenchGeoSearch(search.department);
  if (!department || (chosen.kind !== "department" && chosen.kind !== "region")) return null;
  if (currentDepartments(department).some((code) => chosen.departments.includes(code))) return null;
  return `La ville « ${search.city} » n’est pas dans le département choisi (${search.department}) : retirez l’un des deux critères.`;
}

function statusValuesForSearch(search: SalesSearchParams): string[] | undefined {
  if (search.status?.length) {
    const upcoming = search.status.includes("upcoming");
    return upcoming ? [...OPEN_SALE_STATUSES] : ["__unsupported_catalogue_status__"];
  }
  if (search.transactionType && search.transactionType !== "for_sale") {
    return ["__unsupported_catalogue_transaction__"];
  }
  return [...OPEN_SALE_STATUSES];
}

export function countActiveSearchFilters(search: SalesSearchParams): number {
  return [
    search.minSaleDate || search.maxSaleDate,
    search.city,
    search.department,
    search.tribunal,
    search.saleType,
    search.query,
    search.minPrice,
    search.maxPrice,
    search.minBeds,
    search.minBaths,
    search.minSqft,
    search.maxSqft,
    search.homeTypes?.length,
    search.status?.length,
    search.keywords,
    search.transactionType && search.transactionType !== "for_sale",
    search.occupancy,
    search.dpeClasses?.length,
    search.minScore,
    search.maxPricePerM2,
    search.minYield,
    search.minMarketDiscount,
    search.houseWithLand,
    search.aroundAddress,
    search.yearBuilt,
    search.openHouse,
    search.belowRange,
    search.noPointsToVerify,
    search.pepite,
    search.visitSoon,
  ].filter(Boolean).length;
}

/**
 * Le lieu qu'une alerte suit pour cette recherche : son texte (`query`) y devient une ville, un
 * département ou un code postal, sauf si la recherche a déjà un lieu de ce genre. `query` ne garde que ce
 * qu'aucun de ces critères ne porte (une région, plusieurs départements).
 */
export function alertPlaceFromSearch(search: SalesSearchParams): SearchTextPlace {
  const { department, city } = search;
  const typed = placeFromSearchText(search.query);
  // Un autre département que celui déjà choisi reste du texte : l'évaluation applique les deux.
  const otherDepartment =
    department && typed.department && department !== typed.department
      ? typed.department
      : undefined;
  return {
    department: department || typed.department,
    city: city || typed.city,
    postalCode: typed.postalCode,
    query: typed.query ?? otherDepartment,
  };
}

/** Critères de recherche que les alertes ne savent pas suivre, et leur nom. */
const UNFOLLOWED_CRITERIA: Partial<Record<keyof SalesSearchParams, string>> = {
  // Avec une ville choisie à part, le texte tapé n'a plus de place dans l'alerte.
  query: "texte de la recherche",
  // Une alerte ne regarde que les ventes ouvertes.
  transactionType: "ventes passées ou autres transactions",
  viewport: "zone affichée sur la carte",
  homeTypes: "plusieurs types de bien à la fois",
  minPrice: "mise à prix minimum",
  maxSqft: "surface maximum",
  minBeds: "chambres",
  minBaths: "salles de bain",
  keywords: "mots-clés",
  yearBuilt: "année de construction",
  openHouse: "visite renseignée",
  visitSoon: "visite dans les 7 jours",
  // Une alerte compare à la valeur estimée en pourcentage (`min_market_discount_pct`), pas à la bande publique.
  belowRange: "mise à prix sous la fourchette",
  noPointsToVerify: "sans point à vérifier",
};

function isUnfollowed(search: SalesSearchParams, key: keyof SalesSearchParams): boolean {
  if (key === "query") return Boolean(search.city && placeFromSearchText(search.query).city);
  if (key === "homeTypes") return (search.homeTypes?.length ?? 0) > 1;
  if (key === "transactionType" && search.transactionType === "for_sale") return false;
  return Boolean(search[key]);
}

function unfollowedKeys(search: SalesSearchParams): Array<keyof SalesSearchParams> {
  const keys = Object.keys(UNFOLLOWED_CRITERIA) as Array<keyof SalesSearchParams>;
  return keys.filter((key) => isUnfollowed(search, key));
}

/**
 * Les critères actifs qu'une alerte créée depuis cette recherche ne suivra pas, à dire avant de la créer.
 * Un critère ajouté à la recherche mais pas aux alertes s'ajoute à `UNFOLLOWED_CRITERIA`.
 */
export function unfollowedAlertCriteria(search: SalesSearchParams): string[] {
  return unfollowedKeys(search).map((key) => UNFOLLOWED_CRITERIA[key] ?? key);
}

/** « Non suivi par l’alerte : chambres, mots-clés. », ou `null` quand elle suit tous les critères. */
export function unfollowedAlertNote(search: SalesSearchParams): string | null {
  const labels = unfollowedAlertCriteria(search);
  return labels.length ? `Non suivi par l’alerte : ${labels.join(", ")}.` : null;
}

/** Critères actifs que l'alerte suivra : à zéro, elle préviendrait de toutes les ventes. */
export function countAlertableSearchFilters(search: SalesSearchParams): number {
  // « À venir » : toutes les alertes le font déjà, il ne réduit rien.
  const followed: SalesSearchParams = { ...search, status: undefined };
  for (const key of unfollowedKeys(search)) delete followed[key];
  return countActiveSearchFilters(followed);
}

export function hasClientOnlyFilters(search: SalesSearchParams): boolean {
  return Boolean(
    search.maxPricePerM2 ||
    search.minYield ||
    search.houseWithLand ||
    search.aroundAddress ||
    search.aroundRadius ||
    search.dpeClasses?.length ||
    search.openHouse ||
    // Lus sur les lignes déjà chargées (points à vérifier) ou croisés avec la liste des ventes sous la
    // fourchette (`market-range-filter.ts`) : ni l'un ni l'autre n'est une colonne du catalogue.
    search.belowRange ||
    search.noPointsToVerify ||
    search.visitSoon ||
    search.yearBuilt ||
    // Croisé avec la liste publique des pépites (`pepite-filter.ts`), comme « sous la fourchette ».
    // « Distance » n'a pas besoin de balayage sans adresse (rien à mesurer) : elle suit déjà
    // `aroundAddress` ci-dessus. « Chambres » se trie côté serveur (`beds_desc`).
    search.pepite,
  );
}

export type ClientSearchFilterContext = {
  /**
   * Identifiants des ventes dont la bande est « sous la fourchette » (`under`), pour le filtre
   * `belowRange`. Absent : le filtre ne passe aucune vente plutôt que toutes.
   */
  underRangeSaleIds?: ReadonlySet<string> | null;
  /**
   * Identifiants (en minuscules) des pépites publiables, pour le filtre `pepite`. Absent : le filtre ne
   * passe aucune vente plutôt que toutes.
   */
  pepiteSaleIds?: ReadonlySet<string> | null;
  /** L'occupation est lue pour ce compte (offre Analyse) : comme sur la carte, elle compte parmi les points à vérifier. */
  occupancyVisible?: boolean;
  /**
   * Références de loyer (carte ANIL à la commune), pour le filtre « rendement minimal ». Lues côté
   * serveur (`rent-reference.server.ts`) : le navigateur n'en reçoit pas, et le filtre retombe alors
   * sur le loyer départemental.
   */
  rents?: RentLookup;
  now?: Date;
};

export function applyClientSearchFilters(
  sales: AuctionSale[],
  search: SalesSearchParams,
  center: GeoPoint | null,
  context: ClientSearchFilterContext = {},
): AuctionSale[] {
  return sales.filter((sale) => {
    if (
      search.saleType &&
      !saleVenueMatchesType(getSaleProcedure(sale).venueType, search.saleType)
    ) {
      return false;
    }
    if (search.transactionType === "sold" && !isSoldLike(sale, context.now)) return false;

    const saleSurface = getSaleSurface(sale);
    const surface = saleSurface.value;

    if (search.minPrice != null && (sale.starting_price_eur ?? 0) < search.minPrice) return false;
    if (search.maxPrice != null && (sale.starting_price_eur ?? Infinity) > search.maxPrice) {
      return false;
    }
    if (search.minSqft != null && (surface == null || surface < search.minSqft)) return false;
    if (search.maxSqft != null && (surface == null || surface > search.maxSqft)) return false;
    if (search.minBeds != null && (sale.bedrooms_count ?? 0) < search.minBeds) {
      return false;
    }
    if (search.minBaths != null && (sale.bathrooms_count ?? 0) < search.minBaths) return false;

    if (
      search.homeTypes?.length &&
      !search.homeTypes.some((type) => matchesPropertyTypeFilter(sale.property_type, type))
    ) {
      return false;
    }
    if (search.status?.length && !matchesStatus(sale.status, search.status)) return false;
    if (!dpeMatches(extractDpe(sale).class, search.dpeClasses)) return false;
    if (search.query && !matchesFrenchGeoSearch(sale, search.query)) return false;
    if (search.keywords && !matchesFrenchSearchText(sale, search.keywords)) return false;
    if (search.maxPricePerM2 != null) {
      const ppm = salePricePerM2(sale, saleSurface);
      if (ppm == null || ppm > search.maxPricePerM2) return false;
    }
    if (search.minYield != null) {
      const yieldPct = estimateSaleGrossYieldPct(sale, surface, context.rents?.(sale));
      if (yieldPct == null || yieldPct < search.minYield) return false;
    }
    if (search.houseWithLand && !isHouseWithLand(sale)) return false;
    if (search.aroundRadius != null && center) {
      if (sale.latitude == null || sale.longitude == null) return false;
      const distance = haversineKm(center, { lat: sale.latitude, lng: sale.longitude });
      if (distance > search.aroundRadius) return false;
    }
    if (search.viewport && !saleIsInViewport(sale, search.viewport)) return false;
    if (search.openHouse && listingVisits(sale).length === 0) return false;
    if (search.belowRange) {
      // Jamais un bien occupé : la base ne rend déjà pas « under » pour eux (elle dit « occupied »), et
      // la ligne le confirme quand l'occupation est lue.
      if (!context.underRangeSaleIds?.has(sale.id)) return false;
      if (isOccupiedOccupancyStatus(sale.occupancy_status)) return false;
    }
    if (
      search.noPointsToVerify &&
      pointsToVerify(sale, {
        occupancyVisible: context.occupancyVisible ?? false,
        now: context.now,
      }).length > 0
    ) {
      return false;
    }
    if (search.visitSoon && !saleHasVisitSoon(sale)) return false;
    if (search.pepite && !context.pepiteSaleIds?.has(sale.id.toLowerCase())) return false;

    return true;
  });
}

export function sortClientSearchResults(
  sales: AuctionSale[],
  search: SalesSearchParams,
  center: GeoPoint | null,
): AuctionSale[] {
  const next = [...sales];

  // Même ordre que le serveur (`SORT_CLAUSES.beds_desc` de queries.ts, inconnu en dernier).
  if (search.sort === "beds_desc") {
    next.sort((a, b) => bedroomsForSort(b) - bedroomsForSort(a));
  }

  if (search.sort === "distance" && center) {
    next.sort((a, b) => distanceForSort(a, center) - distanceForSort(b, center));
  }

  return next;
}

export function compactPrice(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "Prix";
  if (Math.abs(value) >= 1_000_000) {
    return `${new Intl.NumberFormat("fr-FR", {
      maximumFractionDigits: Math.abs(value) >= 10_000_000 ? 0 : 1,
    }).format(value / 1_000_000)} M€`;
  }
  if (Math.abs(value) >= 1_000) {
    return `${Math.round(value / 1_000).toLocaleString("fr-FR")} k€`;
  }
  return `${value.toLocaleString("fr-FR")} €`;
}

export function hasCoordinates<T extends AuctionSale>(
  sale: T,
): sale is T & { latitude: number; longitude: number } {
  return sale.latitude != null && sale.longitude != null;
}

export function saleIsInViewport(sale: AuctionSale, viewport: ViewportBounds): boolean {
  if (!hasCoordinates(sale)) return false;
  return (
    sale.latitude <= viewport.north &&
    sale.latitude >= viewport.south &&
    sale.longitude <= viewport.east &&
    sale.longitude >= viewport.west
  );
}

function bedroomsForSort(sale: AuctionSale) {
  return sale.bedrooms_count ?? Number.NEGATIVE_INFINITY;
}

function distanceForSort(sale: AuctionSale, center: GeoPoint) {
  if (sale.latitude == null || sale.longitude == null) return Number.POSITIVE_INFINITY;
  return haversineKm(center, { lat: sale.latitude, lng: sale.longitude });
}

function matchesStatus(value: string | null | undefined, accepted: string[]) {
  if (!value) return false;
  const normalized = value.toLowerCase();
  return accepted.some((candidate) => {
    const normalizedCandidate = candidate.toLowerCase();
    return (
      normalized === normalizedCandidate ||
      (normalizedCandidate === "upcoming" && OPEN_SALE_STATUSES.includes(normalized))
    );
  });
}

/** Même règle que « Vente passée » des cartes (`isPastDueDate`). */
function isSoldLike(sale: AuctionSale, now: Date | undefined) {
  const status = sale.status?.toLowerCase();
  if (status && ["sold", "adjudicated", "past"].includes(status)) return true;
  return isPastDueDate(saleDueDate(sale), now);
}

function intersectDepartmentScopes(
  explicitDepartments: string[] | undefined,
  queryDepartments: string[] | undefined,
): string[] | undefined {
  if (!explicitDepartments?.length) return queryDepartments;
  if (!queryDepartments?.length) return explicitDepartments;
  const queryCodes = new Set(queryDepartments);
  const intersection = explicitDepartments.filter((code) => queryCodes.has(code));
  return intersection.length ? intersection : ["__no_department__"];
}
