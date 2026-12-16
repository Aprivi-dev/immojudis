import { stringOrNumberValue } from "@/lib/guards";

/**
 * Le contrôle de l'audit de valorisation (`valuation-audit.ts`) qui compare le prix au m² de la mise
 * à prix à la médiane DVF, et le libellé affiché d'un point de contrôle enregistré dans un rapport
 * (PDF et lien partagé). Le libellé retiré du contrôle reste dans les rapports enregistrés avant son
 * renommage : seul ce module le connaît.
 */
export const DEVIATION_CHECKPOINT_KEY = "deviation";
export const DEVIATION_CHECKPOINT_LABEL = "Mise à prix vs médiane DVF";
const LEGACY_DEVIATION_CHECKPOINT_LABEL = "Décote vs marché";

/**
 * Libellé affiché d'un point de contrôle enregistré : le libellé courant pour le contrôle d'écart,
 * reconnu à sa clé ou à son ancien libellé (les points à risque, `riskFlags`, n'enregistrent que le
 * libellé) ; le libellé enregistré pour les autres.
 */
export function savedCheckpointLabel(checkpoint: Record<string, unknown>): string {
  if (checkpoint.key === DEVIATION_CHECKPOINT_KEY) return DEVIATION_CHECKPOINT_LABEL;
  const label = stringOrNumberValue(checkpoint.label, "");
  return label === LEGACY_DEVIATION_CHECKPOINT_LABEL ? DEVIATION_CHECKPOINT_LABEL : label;
}
