// Où se situe l'enchère plafond par rapport à la mise à prix, dit en toutes lettres (jamais par la
// seule couleur). Module pur.
import type { CeilingPlan } from "@/lib/bid-ceiling-engine";
import type { FeeRegimeLabels } from "@/lib/fee-regime-definitions";
import { formatPercent, formatPrice } from "@/lib/format";

/** Sous cette part de la mise à prix, l'écart au-dessus de la mise à prix est une marge étroite. */
const NARROW_MARGIN_RATIO = 0.05;

type CeilingStartGapKind = "above" | "narrow" | "below";

/**
 * Le plafond sous la mise à prix, à peine au-dessus (marge étroite) ou au-dessus : seule règle du
 * planificateur et de « La vente en une phrase » (`sale-verdict.ts`). `gap` : plafond moins mise à
 * prix ; `startingPrice` positif.
 */
export function ceilingStartGapKind(gap: number, startingPrice: number): CeilingStartGapKind {
  if (gap < 0) return "below";
  return gap < startingPrice * NARROW_MARGIN_RATIO ? "narrow" : "above";
}

export type CeilingStartGap = {
  kind: CeilingStartGapKind;
  /** Plafond moins mise à prix, en euros (`startingPriceGap` du moteur). */
  gap: number;
  /** Phrase complète à afficher. */
  text: string;
};

/**
 * `null` quand la comparaison n'a pas de sens : plafond non chiffré ou inatteignable, mise à prix
 * absente ou nulle. `terms` : le vocabulaire du régime de la vente (« offre plafond », « première
 * offre possible » pour une vente par offres).
 */
export function describeCeilingStartGap(
  plan: Pick<CeilingPlan, "available" | "reachable" | "maxBid" | "startingPriceGap">,
  startingPrice: number | null | undefined,
  terms: Pick<FeeRegimeLabels, "ceilingTerm" | "referencePriceTerm">,
): CeilingStartGap | null {
  const gap = plan.startingPriceGap;
  if (!plan.available || !plan.reachable || gap == null) return null;
  if (startingPrice == null || !Number.isFinite(startingPrice) || startingPrice <= 0) return null;

  const ceiling = formatPrice(plan.maxBid);
  const start = `la ${terms.referencePriceTerm}`;
  const kind = ceilingStartGapKind(gap, startingPrice);
  if (kind === "below") {
    return {
      kind: "below",
      gap,
      text: `Avec ces hypothèses, votre ${terms.ceilingTerm} (${ceiling}) est ${formatPrice(-gap)} (${formatShortfallShare(-gap / startingPrice)}) sous ${start} : le bien ne tient pas à son prix de départ.`,
    };
  }
  if (kind === "narrow") {
    const above =
      gap === 0 ? `soit exactement ${start}` : `soit ${formatPrice(gap)} au-dessus de ${start}`;
    return {
      kind: "narrow",
      gap,
      text: `Peu d’écart avec ${start} : selon vos hypothèses, votre ${terms.ceilingTerm} est de ${ceiling}, ${above}.`,
    };
  }
  return {
    kind: "above",
    gap,
    text: `Selon vos hypothèses, votre ${terms.ceilingTerm} est de ${ceiling}, soit ${formatPrice(gap)} au-dessus de ${start}.`,
  };
}

/**
 * « 12 % » à partir de 1 %, une décimale entre 0,1 % et 1 %, « moins de 0,1 % » en dessous : on
 * n'écrit jamais « 0 % » ni « −0 % » pour un écart qui existe.
 */
function formatShortfallShare(ratio: number): string {
  const pct = ratio * 100;
  if (pct < 0.1) return "moins de 0,1 %";
  return formatPercent(pct, pct >= 1 ? 0 : 1);
}
