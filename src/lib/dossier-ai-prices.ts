/** Jetons d'un ou plusieurs appels. L'entrée ne comprend pas le cache : le fournisseur le compte à part. */
export type DossierAiTokenCounts = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

/** Jour du relevé de `DOSSIER_AI_PRICES`, affiché avec le coût : à changer avec les prix. */
export const DOSSIER_AI_PRICES_READ_ON = "2026-12-24";

/**
 * Prix en dollars par million de jetons, relevés le jour `DOSSIER_AI_PRICES_READ_ON` sur
 * https://platform.claude.com/docs/en/about-claude/pricing (écriture de cache de 5 minutes, celle de nos appels).
 * La sortie comprend la réflexion du modèle. Un modèle absent d'ici n'a pas de coût connu.
 */
export const DOSSIER_AI_PRICES: Record<string, DossierAiTokenCounts> = {
  "claude-opus-5-5": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
};

export function dossierAiPrices(model: string): DossierAiTokenCounts | null {
  return Object.hasOwn(DOSSIER_AI_PRICES, model) ? DOSSIER_AI_PRICES[model] : null;
}

/**
 * Coût en microdollars (un nombre de jetons multiplié par un prix par million de jetons) ; `null` quand le prix
 * du modèle n'est pas connu.
 */
export function dossierAiCostMicroUsd(model: string, tokens: DossierAiTokenCounts): number | null {
  const prices = dossierAiPrices(model);
  if (!prices) return null;
  return (
    tokens.input * prices.input +
    tokens.cacheWrite * prices.cacheWrite +
    tokens.cacheRead * prices.cacheRead +
    tokens.output * prices.output
  );
}
