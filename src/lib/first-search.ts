import { parseNumericInput } from "@/lib/parse-numeric-input";
import { HOME_TYPE_OPTIONS } from "@/lib/search/search-filters";
import { departmentFromSearchText } from "@/lib/search/french-geo-search";
import type { SalesSearchUrlRecord } from "@/lib/search/search-url-state";

export type FirstSearch = {
  area: string;
  maxPrice: string;
  homeType: string;
};

export function firstSearchToUrl(search: FirstSearch): SalesSearchUrlRecord {
  const maxPrice = parseNumericInput(search.maxPrice);
  // Un code postal vaut ici son département : la première recherche montre assez de ventes. Tout autre
  // texte est cherché tel quel ; l'alerte y lit une ville (`alertPlaceFromSearch`).
  const area = search.area.trim().slice(0, 120);
  const department = departmentFromSearchText(area) ?? undefined;
  return {
    query: department ? undefined : area || undefined,
    department,
    maxPrice: maxPrice && maxPrice > 0 ? maxPrice : undefined,
    homeTypes: HOME_TYPE_OPTIONS.some((option) => option.value === search.homeType)
      ? search.homeType
      : undefined,
  };
}
