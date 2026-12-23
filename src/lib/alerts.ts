import { validCalendarDay } from "./calendar-day";
import {
  MARKET_GAP_ALERT_REASON,
  PEPITE_ALERT_REASON,
  RENT_YIELD_ALERT_REASON,
} from "./alert-reasons";
import { saleDateBoundary } from "./search/sale-date-range";
import { departmentCode } from "@/lib/department-code";
import { dpeMatches, extractDpe } from "@/lib/dpe";
import { currentFilterValue } from "@/lib/legacy-filter-values";
import { matchesOccupancyFilter } from "@/lib/occupancy-filter";
import { occupancyClass } from "@/lib/occupancy-status";
import { matchesPropertyTypeFilter, propertyFamily } from "@/lib/property-type-family";
import { getSaleProcedure } from "@/lib/sale-procedure";
import {
  frenchSearchTerms,
  matchesFrenchGeoSearch,
  normalizeFrenchSearchText,
  resolveFrenchGeoSearch,
} from "@/lib/search/french-geo-search";
import { parseSaleType, saleVenueMatchesType } from "@/lib/sale-types";
import { estimateSaleGrossYieldPct, pricePerM2 } from "@/lib/geo";
import { activeMinYield } from "@/lib/yield-criteria";
import type { RentLookup } from "@/lib/rent-reference";
import { getSaleSurface } from "@/lib/surface";
import type { AuctionSale, UserAlert, UserWatchedZone } from "@/lib/types";
import { watchedZoneMatchesSale, watchedZoneSummary } from "@/lib/watched-zones-shared";

export type AlertMatchContext = {
  marketDiscountPct?: number | null;
  watchedZone?: UserWatchedZone | null;
  /**
   * Identifiants (en minuscules) des pépites publiables, pour le critère « Seulement les pépites »
   * (`advanced_criteria.pepite_only`). Absent : une alerte qui le demande ne retient aucune vente.
   */
  pepiteSaleIds?: ReadonlySet<string> | null;
  /**
   * Références de loyer (carte ANIL à la commune), pour le critère de rendement minimal. Absent : le
   * loyer départemental sert de repli.
   */
  rents?: RentLookup;
};

export type AlertMatchResult = {
  matches: boolean;
  reasons: string[];
};

/** Une alerte « Seulement les pépites » (`advanced_criteria.pepite_only`). */
export function isPepiteAlert(alert: Partial<Pick<UserAlert, "advanced_criteria">>): boolean {
  return alert.advanced_criteria?.pepite_only === true;
}

export function alertMatchesSale(
  alert: Pick<
    UserAlert,
    | "city"
    | "department"
    | "property_type"
    | "max_price_eur"
    | "min_surface_m2"
    | "occupancy_status"
    | "min_investment_score"
    | "max_price_per_m2"
    | "min_yield_pct"
    | "min_market_discount_pct"
    | "dpe_classes"
    | "require_house_with_land"
  > &
    Partial<Pick<UserAlert, "advanced_criteria">>,
  sale: AuctionSale,
  context: AlertMatchContext = {},
): AlertMatchResult {
  const reasons: string[] = [];
  const minSaleDate = validCalendarDay(alert.advanced_criteria?.min_sale_date);
  const maxSaleDate = validCalendarDay(alert.advanced_criteria?.max_sale_date);
  if (minSaleDate || maxSaleDate) {
    const saleTime = sale.sale_date ? Date.parse(sale.sale_date) : NaN;
    if (
      !Number.isFinite(saleTime) ||
      (minSaleDate && saleTime < Date.parse(saleDateBoundary(minSaleDate))) ||
      (maxSaleDate && saleTime > Date.parse(saleDateBoundary(maxSaleDate, true)))
    )
      return noMatch("vente hors période");
  }
  const saleType = parseSaleType(alert.advanced_criteria?.sale_type);
  if (saleType && !saleVenueMatchesType(getSaleProcedure(sale).venueType, saleType)) {
    return noMatch("type de vente différent");
  }
  if (!matchesAlertQueryScope(sale, alert.advanced_criteria?.query)) {
    return noMatch("secteur différent");
  }
  if (!matchesAlertTribunal(sale, alert.advanced_criteria?.tribunal)) {
    return noMatch("tribunal différent");
  }
  if (isPepiteAlert(alert) && !context.pepiteSaleIds?.has(sale.id.toLowerCase())) {
    return noMatch("pas une pépite");
  }
  const saleSurface = getSaleSurface(sale);
  const surface = saleSurface.value;
  const ppm2 = pricePerM2(sale.starting_price_eur, surface, saleSurface.kind);
  const yieldPct = estimateSaleGrossYieldPct(sale, surface, context.rents?.(sale));
  const minYield = activeMinYield(alert.min_yield_pct);
  const dpe = extractDpe(sale).class;
  const acceptedDpeClasses = alert.dpe_classes ?? [];

  if (context.watchedZone && !watchedZoneMatchesSale(context.watchedZone, sale)) {
    return noMatch("hors zone surveillée");
  }
  if (alert.city && !sameText(sale.city, alert.city)) return noMatch("ville différente");
  if (alert.department && !sameDepartment(sale.department, alert.department)) {
    return noMatch("département différent");
  }
  if (alert.property_type && !matchesPropertyTypeFilter(sale.property_type, alert.property_type)) {
    return noMatch("type de bien différent");
  }
  if (alert.max_price_eur != null && (sale.starting_price_eur ?? Infinity) > alert.max_price_eur) {
    return noMatch("budget dépassé");
  }
  if (alert.min_surface_m2 != null && (surface == null || surface < alert.min_surface_m2)) {
    return noMatch("surface insuffisante");
  }
  if (alert.occupancy_status) {
    // Une valeur enregistrée sans classe d'occupation ne retient aucune vente.
    const occupancy = occupancyClass(currentFilterValue(alert.occupancy_status));
    if (!occupancy || !matchesOccupancyFilter(sale.occupancy_status, occupancy)) {
      return noMatch("occupation différente");
    }
  }
  if (
    alert.min_investment_score != null &&
    (sale.investment_score == null || sale.investment_score < alert.min_investment_score)
  ) {
    return noMatch("score insuffisant");
  }
  if (alert.max_price_per_m2 != null && (ppm2 == null || ppm2 > alert.max_price_per_m2)) {
    return noMatch("prix au m² trop élevé");
  }
  if (minYield != null) {
    if (yieldPct == null) return noMatch("pas de rendement estimé");
    if (yieldPct < minYield) return noMatch("rendement estimé insuffisant");
  }
  if (!dpeMatches(dpe, acceptedDpeClasses)) return noMatch("classe DPE différente");
  if (alert.require_house_with_land && !isHouseWithLand(sale)) {
    return noMatch("maison avec terrain absente");
  }
  if (
    alert.min_market_discount_pct != null &&
    (context.marketDiscountPct == null || context.marketDiscountPct < alert.min_market_discount_pct)
  ) {
    return noMatch("décote marché insuffisante");
  }

  if (alert.max_price_per_m2 != null && ppm2 != null) reasons.push("prix au m²");
  if (minYield != null) reasons.push(RENT_YIELD_ALERT_REASON);
  if (acceptedDpeClasses.length && dpe) reasons.push(`DPE ${dpe}`);
  if (alert.require_house_with_land) reasons.push("terrain");
  if (alert.min_market_discount_pct != null) reasons.push(MARKET_GAP_ALERT_REASON);
  if (context.watchedZone) reasons.push(watchedZoneSummary(context.watchedZone));
  // Texte seulement : jamais un montant dans une alerte (voir `email-alerts.ts`).
  if (isPepiteAlert(alert)) reasons.push(PEPITE_ALERT_REASON);
  if (alertTribunalTerms(alert.advanced_criteria?.tribunal).length) reasons.push("tribunal");

  return { matches: true, reasons };
}

function alertTribunalTerms(tribunal: unknown): string[] {
  return typeof tribunal === "string" ? frenchSearchTerms(tribunal) : [];
}

/**
 * Critère « tribunal » (`advanced_criteria.tribunal`) : la même règle que le filtre « tribunal » du
 * catalogue, pour que l'alerte et la recherche qu'elle ouvre désignent les mêmes ventes. Chaque mot
 * du texte doit se trouver dans le tribunal, son nom, sa ville ou son code. Une vente dont le
 * tribunal n'est pas renseigné ne correspond pas : on ne devine jamais un rattachement.
 */
function matchesAlertTribunal(sale: AuctionSale, tribunal: unknown): boolean {
  const terms = alertTribunalTerms(tribunal);
  if (!terms.length) return true;
  const haystack = normalizeFrenchSearchText(
    [sale.tribunal, sale.tribunal_name, sale.tribunal_city, sale.tribunal_code]
      .filter(Boolean)
      .join(" "),
  );
  return terms.every((term) => haystack.includes(term));
}

/**
 * Une recherche enregistrée garde parfois le texte tapé dans la barre de recherche (`query`). Quand
 * ce texte désigne un secteur (code ou nom de département, région, code postal), la recherche du
 * catalogue le traite comme un filtre géographique : l'alerte fait de même, sinon « 26 » serait
 * sans effet et l'alerte correspondrait à toutes les ventes. Un texte libre n'est pas évalué ici
 * (les champs de description ne sont pas chargés pour les alertes).
 */
function matchesAlertQueryScope(sale: AuctionSale, query: unknown): boolean {
  if (typeof query !== "string" || !query.trim()) return true;
  const scope = resolveFrenchGeoSearch(query);
  if (scope.kind === "text" || scope.kind === "empty") return true;
  return matchesFrenchGeoSearch(sale, query);
}

/**
 * Maison ou immeuble avec un terrain ou un jardin connu (critère `require_house_with_land`, que la
 * colonne décrit ainsi). Le titre ne sert que si le type de bien n'est pas qualifié.
 */
export function isHouseWithLand(sale: AuctionSale): boolean {
  const typed = propertyFamily(sale.property_type);
  const family = typed === "unknown" || typed === "other" ? propertyFamily(sale.title) : typed;
  const houseLike = family === "house" || family === "building";
  return houseLike && (Boolean(sale.has_garden) || (sale.land_surface_m2 ?? 0) > 0);
}

function noMatch(reason: string): AlertMatchResult {
  return { matches: false, reasons: [reason] };
}

function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  return normalize(a) === normalize(b);
}

/**
 * Même département des deux côtés : le catalogue stocke le code (« 33 », « 2A ») mais parfois le nom
 * (« Gironde »), comme la recherche qui compare les codes. Un texte qui n'est pas un département
 * connu ne se compare que tel quel (sans tenir compte de la casse ni des accents).
 */
function sameDepartment(
  saleDepartment: string | null | undefined,
  alertDepartment: string,
): boolean {
  const wanted = departmentCode(alertDepartment);
  const actual = departmentCode(saleDepartment);
  if (wanted && actual) return wanted === actual;
  return sameText(saleDepartment, alertDepartment);
}

function normalize(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}
