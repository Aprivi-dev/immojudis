import { propertyTypeLabel } from "@/lib/format";
import { compactPrice } from "@/lib/format/compact-price";
import { saleTypeFilterLabel } from "@/lib/sale-types";
import type { SalesSearchParams } from "@/lib/search/search-url-state";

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
