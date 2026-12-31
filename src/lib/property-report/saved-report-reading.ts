import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { asRecord } from "@/lib/guards";
import { analysisForOpenRegimes, ceilingForOpenRegimes } from "./ceiling-switch";
import { analysisForMarketSnapshot, analysisForWithheldGap } from "./market-snapshot-reading";
import { inCurrentWording } from "./saved-wording";

/**
 * L'analyse et le plafond d'un rapport enregistré tels que le PDF et la page partagée les rendent
 * aujourd'hui, sans réécrire le rapport stocké : dans les mots courants (`inCurrentWording`), le
 * plafond masqué quand son régime de frais est fermé (`ceiling-switch.ts`), ni écart ni fourchette
 * tirés d'une estimation non fiable (`analysisForMarketSnapshot`), ni écart dans l'audit quand il est
 * volontairement non indiqué (`analysisForWithheldGap`).
 */
export function savedReportForDisplay({
  analysis,
  ceiling,
  market,
  regimes,
}: {
  /** `report_snapshot.analysis`, déjà filtré pour l'offre de la lecture. */
  analysis: unknown;
  /** `ceiling_snapshot`. */
  ceiling: unknown;
  /** `market_snapshot` : l'estimation figée avec le rapport. */
  market: unknown;
  /** Régimes de frais ouverts (`openFeeRegimesFromEnv`). */
  regimes: readonly FeeRegimeKey[];
}): { analysis: Record<string, unknown>; ceiling: Record<string, unknown> } {
  const savedCeiling = asRecord(inCurrentWording(ceiling));
  return {
    analysis: analysisForWithheldGap(
      analysisForMarketSnapshot(
        analysisForOpenRegimes(asRecord(inCurrentWording(analysis)), savedCeiling, regimes),
        market,
      ),
    ),
    ceiling: ceilingForOpenRegimes(savedCeiling, regimes),
  };
}
