import type { LoginPageMode } from "@/lib/navigation";
import { saleDetailReturnPath } from "@/lib/sale-return-path";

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
