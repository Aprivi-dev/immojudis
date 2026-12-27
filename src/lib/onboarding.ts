import type { LoginPageMode } from "@/lib/navigation";
import { HOME_TYPE_OPTIONS } from "@/lib/search/search-filters";
import { saleDetailReturnPath } from "@/lib/sale-return-path";
import type { SalesSearchUrlRecord } from "@/lib/search/search-url-state";
import { departmentFromSearchText } from "@/lib/search/french-geo-search";

/** Paramètre de `/bienvenue` qui porte la fiche à retrouver après la première recherche. */
export const ONBOARDING_RETURN_PARAM = "retour";

/**
 * Ancre du plafond sur la fiche : le calcul quand il est ouvert ; sinon la fiche mène au bloc le plus
 * proche, puis à la section « Prix et plafond » (`revealAnchor`).
 */
export const SALE_CEILING_ANCHOR = "calculation";

export function postAuthDestination({
  mode,
  redirect,
  professional,
}: {
  mode: LoginPageMode;
  redirect?: string;
  professional: boolean;
}): string {
  // Une personne qui crée son compte depuis une fiche passe aussi par la première recherche, puis
  // retrouve la fiche (`/bienvenue?retour=`) ; une personne qui se connecte y retourne directement.
  if (mode === "investor" && !professional) {
    const sale = saleDetailReturnPath(redirect);
    if (sale) return `/bienvenue?${ONBOARDING_RETURN_PARAM}=${encodeURIComponent(sale)}`;
  }
  // Preserve a listing, checkout or filtered search that prompted registration.
  if (redirect && redirect !== "/sales") return redirect;
  if (mode === "investor" && !professional) return "/bienvenue";
  return redirect ?? (professional || mode === "professional" ? "/espace-pro" : "/sales");
}

export type FirstSearch = {
  area: string;
  maxPrice: string;
  homeType: string;
};

export function firstSearchToUrl(search: FirstSearch): SalesSearchUrlRecord {
  const maxPrice = Number(search.maxPrice);
  // Un code postal vaut ici son département : la première recherche montre assez de ventes. Tout autre
  // texte est cherché tel quel ; l'alerte y lit une ville (`alertPlaceFromSearch`).
  const area = search.area.trim().slice(0, 120);
  const department = departmentFromSearchText(area) ?? undefined;
  return {
    query: department ? undefined : area || undefined,
    department,
    maxPrice:
      Number.isFinite(maxPrice) && maxPrice > 0 && maxPrice <= 1_000_000_000 ? maxPrice : undefined,
    homeTypes: HOME_TYPE_OPTIONS.some((option) => option.value === search.homeType)
      ? search.homeType
      : undefined,
  };
}
