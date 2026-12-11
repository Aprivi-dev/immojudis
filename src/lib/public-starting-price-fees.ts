// Frais de la vente estimés à la mise à prix, pour le calcul de la fiche publique : le barème du régime de la
// vente et ses frais par défaut (`saleYieldFeeOptions`, les mêmes que le rendement brut de la fiche), sans
// aucune donnée réservée. Calculé par le serveur au rendu de la page : le navigateur n'embarque pas le calcul
// des frais (budget de JavaScript client, voir `check-build-budgets.mjs`), seul le montant lui est envoyé.
import { feeRegimeForSale } from "@/lib/fee-regime";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { computeAcquisitionCosts } from "@/lib/profitability";
import { saleYieldFeeOptions } from "@/lib/sale-yield-fees";
import type { AuctionSale } from "@/lib/types";

/** Les frais de la vente à la mise à prix, et le libellé de leur ligne dans le calcul du régime. */
export type PublicStartingPriceFees = {
  /** Libellé de la ligne des frais dans le calcul du régime : « Frais de la vente », « Frais de l’opération ». */
  stepLabel: string;
  amount: number;
  /**
   * Hypothèses comptées dans `amount`, telles que le calcul les a retenues (valeurs par défaut de
   * `profitability.ts` pour le tribunal) : frais préalables et honoraires de l'avocat enchérisseur. 0 : le
   * régime ne les compte pas (vente notariale).
   */
  preliminaryFees: number;
  lawyerFees: number;
};

/**
 * Les frais de la vente à la mise à prix, ou `null` : pas de mise à prix publiée, ou régime de frais inconnu ou
 * fermé (vente notariale aux conditions illisibles, vente domaniale) : aucun barème sûr, aucun montant.
 */
export function publicStartingPriceFees(
  sale: AuctionSale,
  open?: readonly FeeRegimeKey[],
): PublicStartingPriceFees | null {
  const price = sale.starting_price_eur;
  if (price == null || !(price > 0)) return null;
  const regime = feeRegimeForSale(sale, open);
  if (!regime) return null;
  const costs = computeAcquisitionCosts({
    ...saleYieldFeeOptions(sale, open),
    price,
    department: sale.department,
  });
  return {
    stepLabel: regime.labels.feesStepLabel,
    amount: Math.round(costs.acquisitionFeesTotal),
    preliminaryFees: Math.round(costs.fpt),
    lawyerFees: Math.round(costs.lawyerFees),
  };
}
