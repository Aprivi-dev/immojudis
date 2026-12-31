// Pourquoi l'enchère plafond n'est pas chiffrée : un motif court à afficher à la place d'un
// « À compléter » ou d'un « Aucune » sans explication.
import type { CeilingPlan } from "@/lib/bid-ceiling-engine";
import type { MarketContext } from "@/lib/market.server";
import { PARTIAL_RIGHTS_MENTION } from "@/lib/partial-rights";
import type { BuiltSurfaceGap } from "@/lib/surface";

export type CeilingGap = {
  /**
   * `incomplete` : il manque une donnée. `unprofitable` : le calcul est fait, sans enchère rentable.
   * `refused` : la vente n'est pas estimée (droit partiel), il n'y a rien à compléter. `land` : un
   * terrain nu n'a pas la surface bâtie sur laquelle le plafond repose, rien ne peut l'y ajouter.
   */
  kind: "incomplete" | "unprofitable" | "refused" | "land";
  /** Motif en minuscules, sans point final. */
  reason: string;
};

/** Plafond calculé, mais inatteignable : même le premier euro dépasse le budget total maximal. */
export const UNPROFITABLE_HEADLINE = "Aucun prix ne tient";
export const UNPROFITABLE_EXPLANATION =
  "Les frais, les travaux et la libération dépassent déjà le budget que permettent la valeur du bien et vos objectifs.";

/** Une surface est publiée, mais sous celle d'un logement (`MIN_DWELLING_SURFACE_M2`). */
export const SMALL_SURFACE_REASON = "surface trop petite pour ce calcul";

/** Motif pour lequel la valeur de marché manque, d'après la surface et l'état du calcul. */
export function valueGapReason({
  surface,
  marketStatus,
  marketCode,
}: {
  surface: number | null | undefined;
  marketStatus?: MarketContext["status"] | null;
  marketCode?: MarketContext["code"];
}): string {
  if (surface == null || !(surface > 0)) return "surface manquante";
  if (marketStatus === "queued" || marketStatus === "refreshing") return "estimation en cours";
  if (marketStatus === "insufficient_data" && marketCode === "NO_COMPARABLES") {
    return "pas assez de ventes comparables";
  }
  if (marketStatus === "insufficient_data" || marketStatus === "failed") {
    return "estimation indisponible";
  }
  return "valeur de marché manquante";
}

/**
 * `null` quand un plafond est chiffré. `surfaceGap` : pourquoi la vente n'a pas de surface utilisable
 * (`builtSurfaceGap`). Un droit partiel passe avant la surface (la saisir n'y changerait
 * rien), sauf si l'utilisateur a saisi son prix au m² à la place de l'estimation.
 */
export function ceilingGap(
  plan: Pick<CeilingPlan, "available" | "reachable" | "reason">,
  valueReason: string = "valeur de marché manquante",
  {
    partialRights = false,
    manualPricePerM2,
    surfaceGap = null,
  }: {
    partialRights?: boolean;
    manualPricePerM2?: number | null;
    surfaceGap?: BuiltSurfaceGap | null;
  } = {},
): CeilingGap | null {
  if (plan.available && plan.reachable) return null;
  if (plan.available) return { kind: "unprofitable", reason: "aucune enchère rentable" };
  if (surfaceGap === "land") return { kind: "land", reason: "terrain" };
  if (partialRights && !((manualPricePerM2 ?? 0) > 0)) {
    return { kind: "refused", reason: PARTIAL_RIGHTS_MENTION };
  }
  if (plan.reason?.toLowerCase().includes("surface")) {
    return {
      kind: "incomplete",
      reason: surfaceGap === "too_small" ? SMALL_SURFACE_REASON : "surface manquante",
    };
  }
  return { kind: "incomplete", reason: valueReason };
}

/** Le motif à la place du montant : « À compléter » seulement quand il y a quelque chose à compléter. */
export function ceilingGapText({ kind, reason }: CeilingGap): string {
  return `${kind === "refused" || kind === "land" ? "Non calculé" : "À compléter"}\u00a0: ${reason}`;
}

/** Ce qui empêche le plafond d'une vente débloquée d'être chiffré, dit avant et après le déblocage. */
export type UnlockCeilingGap = {
  /** Motif en minuscules, sans point final (« surface absente »). */
  reason: string;
  /** Le motif est la surface : l'utilisateur peut saisir celle qu'il a lue dans les pièces. */
  surface: boolean;
  /** La vente n'est pas estimée : rien à compléter, seul un prix au m² saisi donne un plafond. */
  refused?: true;
  /** Un terrain nu : pas de plafond, et rien à saisir. */
  land?: true;
};

export const UNLOCK_GAP_SURFACE = "surface absente";
export const UNLOCK_GAP_CONFLICT = "données de l’annonce contradictoires";
export const UNLOCK_GAP_REVIEW = "données de l’annonce en cours de vérification";

/**
 * Le plafond restera (ou est resté) à compléter : conflit de valorisation, champ critique bloqué
 * par la relecture IA, droit partiel mentionné par l'annonce, surface absente
 * (`assessSaleCeilingInputs`, après la surface saisie par l'utilisateur), puis, une fois les données
 * de la vente lues, le motif du plan (`ceilingGap`) quand il manque une donnée. `null` : rien de connu
 * n'empêche le calcul. Une estimation en cours (`pending`) n'est pas un manque : elle n'empêche rien.
 *
 * Information seulement : la règle de décompte des déblocages ne dépend pas de ce résultat.
 */
export function unlockCeilingGap({
  inputs,
  gap = null,
  pending = false,
  partialRights = false,
  surfaceGap = null,
}: {
  inputs: {
    valuationConflict: string | null;
    blocked: { critical: boolean };
    surface: number | null;
  };
  gap?: CeilingGap | null;
  pending?: boolean;
  /** Avant le déblocage : la bande de la vente dit un droit partiel (après, c'est `gap` qui le dit). */
  partialRights?: boolean;
  /** Pourquoi la vente n'a pas de surface utilisable (`builtSurfaceGap`). */
  surfaceGap?: BuiltSurfaceGap | null;
}): UnlockCeilingGap | null {
  if (inputs.valuationConflict) return { reason: UNLOCK_GAP_CONFLICT, surface: false };
  if (inputs.blocked.critical) return { reason: UNLOCK_GAP_REVIEW, surface: false };
  // Avant le déblocage, ces deux motifs ne sont connus que du serveur : `gap` les porte.
  if (gap?.reason === UNLOCK_GAP_CONFLICT || gap?.reason === UNLOCK_GAP_REVIEW) {
    return { reason: gap.reason, surface: false };
  }
  if (surfaceGap === "land") return { reason: "terrain", surface: false, land: true };
  if (partialRights || gap?.kind === "refused") {
    return { reason: PARTIAL_RIGHTS_MENTION, surface: false, refused: true };
  }
  if (inputs.surface == null || !(inputs.surface > 0)) {
    return surfaceGap === "too_small"
      ? { reason: SMALL_SURFACE_REASON, surface: false }
      : { reason: UNLOCK_GAP_SURFACE, surface: true };
  }
  if (pending || gap?.kind !== "incomplete" || gap.reason === "estimation en cours") return null;
  return gap.reason === "surface manquante"
    ? { reason: UNLOCK_GAP_SURFACE, surface: true }
    : { reason: gap.reason, surface: false };
}
