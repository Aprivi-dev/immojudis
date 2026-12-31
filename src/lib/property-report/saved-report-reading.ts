import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { asRecord } from "@/lib/guards";
import { analysisForOpenRegimes, ceilingForOpenRegimes } from "./ceiling-switch";
import { analysisForMarketSnapshot, analysisForWithheldGap } from "./market-snapshot-reading";
import { analysisInSaleWording, inSaleWording } from "./out-of-court-wording";
import { outOfCourtWording } from "./report-wording";
import { inCurrentWording } from "./saved-wording";
import { analysisForUnknownFees } from "./unknown-fees-reading";

/**
 * L'analyse, les sources et le plafond d'un rapport enregistré tels que le PDF et la page partagée les
 * rendent aujourd'hui, sans réécrire le rapport stocké : dans les mots courants (`inCurrentWording`),
 * le plafond masqué quand son régime de frais est fermé (`ceiling-switch.ts`), ni écart ni fourchette
 * tirés d'une estimation non fiable (`analysisForMarketSnapshot`), ni écart dans l'audit quand il est
 * volontairement non indiqué (`analysisForWithheldGap`), ni frais, ni rendement, ni renvoi au plafond
 * pour une vente sans régime de frais (`analysisForUnknownFees`). Cette étape suit
 * celles de l'écart, qui réécrivent des consignes ; les mots du type de vente viennent en dernier
 * (`out-of-court-wording.ts`) : les étapes précédentes reconnaissent leurs propres phrases.
 */
export function savedReportForDisplay({
  analysis,
  traceability,
  sale,
  ceiling,
  market,
  regimes,
}: {
  /** `report_snapshot.analysis`, déjà filtré pour l'offre de la lecture. */
  analysis: unknown;
  /** `report_snapshot.sourceTraceability`. */
  traceability: unknown;
  /** `report_snapshot.sale`. */
  sale: Record<string, unknown>;
  /** `ceiling_snapshot`. */
  ceiling: unknown;
  /** `market_snapshot` : l'estimation figée avec le rapport. */
  market: unknown;
  /** Régimes de frais ouverts (`openFeeRegimesFromEnv`). */
  regimes: readonly FeeRegimeKey[];
}): {
  analysis: Record<string, unknown>;
  traceability: Record<string, unknown>;
  ceiling: Record<string, unknown>;
} {
  const savedCeiling = asRecord(inCurrentWording(ceiling));
  const wording = outOfCourtWording(savedCeiling.regime, sale.venueType);
  return {
    analysis: analysisInSaleWording(
      analysisForUnknownFees(
        analysisForWithheldGap(
          analysisForMarketSnapshot(
            analysisForOpenRegimes(asRecord(inCurrentWording(analysis)), savedCeiling, regimes),
            market,
          ),
        ),
        savedCeiling,
      ),
      wording,
    ),
    traceability: asRecord(inSaleWording(inCurrentWording(traceability), wording)),
    ceiling: ceilingForOpenRegimes(savedCeiling, regimes),
  };
}
