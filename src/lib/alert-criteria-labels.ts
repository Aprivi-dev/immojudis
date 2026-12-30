import { activeMinYield } from "@/lib/min-yield";
import { YIELD_CRITERIA_SCOPE } from "@/lib/yield-criteria";
import { ignoredAlertQuery } from "@/lib/alert-place";
import { formatDate, formatPrice, occupancyLabel, propertyTypeLabel } from "@/lib/format";
import { lowerFirst } from "@/lib/format/text";
import { currentFilterValue } from "@/lib/legacy-filter-values";
import { pathWithSearch } from "@/lib/navigation";
import { PEPITE_ALERT_LABEL } from "@/lib/pepite-copy";
import { salesSearchToUrlRecord, type SalesSearchParams } from "@/lib/search/search-url-state";
import { parseSaleType, saleTypeFilterLabel } from "@/lib/sale-types";
import type { UserAlert } from "@/lib/types";

export type AlertFrequency = "daily" | "weekly";

export const ALERT_FREQUENCY_LABELS: Record<AlertFrequency, string> = {
  daily: "Quotidienne",
  weekly: "Hebdomadaire",
};

/** « Immédiate » n'existe pas côté serveur : elle est traitée comme quotidienne. */
export function normalizeAlertFrequency(value: UserAlert["alert_frequency"]): AlertFrequency {
  return value === "weekly" ? "weekly" : "daily";
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Les critères d'une alerte en phrases simples, dans l'ordre où on les cherche. */
export function alertCriteriaSummary(
  alert: Pick<
    UserAlert,
    | "department"
    | "city"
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
    | "advanced_criteria"
  >,
): string[] {
  const criteria: string[] = [];
  const advanced = alert.advanced_criteria ?? {};

  const place =
    [alert.city, alert.department].filter(Boolean).join(", ") || text(advanced.postal_code);
  const query = text(advanced.query);
  if (place) criteria.push(`Lieu : ${place}`);
  else if (query) criteria.push(`${ignoredAlertQuery(query) ? "Texte" : "Lieu"} : ${query}`);
  const around = text(advanced.around_address);
  if (around) {
    const radius = number(advanced.around_radius_km);
    criteria.push(`Autour de ${around}${radius ? ` (${radius} km)` : ""}`);
  }
  const saleType = parseSaleType(advanced.sale_type);
  if (saleType) criteria.push(`Vente : ${lowerFirst(saleTypeFilterLabel(saleType))}`);
  const tribunal = text(advanced.tribunal);
  if (tribunal) criteria.push(`Tribunal : ${tribunal}`);
  if (alert.property_type) criteria.push(`Bien : ${propertyTypeLabel(alert.property_type)}`);
  if (alert.max_price_eur != null) {
    criteria.push(`Mise à prix maximale : ${formatPrice(alert.max_price_eur)}`);
  }
  if (alert.min_surface_m2 != null) criteria.push(`Surface minimale : ${alert.min_surface_m2} m²`);
  if (alert.max_price_per_m2 != null) {
    criteria.push(`Prix maximal : ${formatPrice(alert.max_price_per_m2)} par m²`);
  }
  if (alert.occupancy_status)
    criteria.push(`Occupation : ${occupancyLabel(currentFilterValue(alert.occupancy_status))}`);
  const minYield = activeMinYield(alert.min_yield_pct);
  if (minYield != null)
    criteria.push(
      `Rendement brut minimal à la mise à prix : ${minYield} %, ${YIELD_CRITERIA_SCOPE}`,
    );
  if (alert.min_market_discount_pct != null) {
    criteria.push(
      `Mise à prix au moins ${alert.min_market_discount_pct} % sous la valeur estimée (seulement pour les biens déclarés libres)`,
    );
  }
  if (alert.min_investment_score != null) {
    criteria.push(`Score d’investissement : ${alert.min_investment_score} sur 100 au moins`);
  }
  if (alert.dpe_classes?.length) criteria.push(`DPE : ${alert.dpe_classes.join(", ")}`);
  if (alert.require_house_with_land) criteria.push("Maison avec terrain");
  if (advanced.pepite_only === true) criteria.push(PEPITE_ALERT_LABEL);
  const from = text(advanced.min_sale_date);
  const to = text(advanced.max_sale_date);
  if (from || to) {
    criteria.push(
      from && to
        ? `Audience entre le ${formatDate(from)} et le ${formatDate(to)}`
        : from
          ? `Audience à partir du ${formatDate(from)}`
          : `Audience jusqu'au ${formatDate(to)}`,
    );
  }
  return criteria;
}

function nonNegativeNumber(value: unknown): number | undefined {
  const parsed = number(value);
  return parsed != null && parsed >= 0 ? parsed : undefined;
}

type AlertSearchCriteria = Pick<
  UserAlert,
  | "department"
  | "city"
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
  | "advanced_criteria"
>;

/** Les critères d'une alerte, dans la forme d'une recherche du catalogue. */
export function alertToSalesSearch(alert: AlertSearchCriteria): SalesSearchParams {
  const advanced = alert.advanced_criteria ?? {};
  return {
    department: alert.department || undefined,
    city: alert.city || undefined,
    homeTypes: alert.property_type ? [alert.property_type] : undefined,
    maxPrice: alert.max_price_eur ?? undefined,
    minSqft: alert.min_surface_m2 ?? undefined,
    occupancy: alert.occupancy_status || undefined,
    minScore: alert.min_investment_score ?? undefined,
    maxPricePerM2: alert.max_price_per_m2 ?? undefined,
    minYield: activeMinYield(alert.min_yield_pct) ?? undefined,
    minMarketDiscount: alert.min_market_discount_pct ?? undefined,
    dpeClasses: alert.dpe_classes?.length ? alert.dpe_classes : undefined,
    houseWithLand: alert.require_house_with_land ? true : undefined,
    minSaleDate: text(advanced.min_sale_date) ?? undefined,
    maxSaleDate: text(advanced.max_sale_date) ?? undefined,
    tribunal: text(advanced.tribunal) ?? undefined,
    saleType: parseSaleType(advanced.sale_type),
    query: text(advanced.query) ?? text(advanced.postal_code) ?? undefined,
    aroundAddress: text(advanced.around_address) ?? undefined,
    aroundRadius: nonNegativeNumber(advanced.around_radius_km),
    pepite: advanced.pepite_only === true ? true : undefined,
  };
}

/** Adresse du catalogue qui montre les ventes correspondant aux critères d'une alerte. */
export function alertSalesPath(alert: AlertSearchCriteria): string {
  return pathWithSearch("/sales", salesSearchToUrlRecord(alertToSalesSearch(alert)));
}
