// Libellés des lignes du calcul de l'enchère plafond que la fiche publique nomme sans valeur. Le moteur
// (`bid-ceiling-engine.ts`) et le calcul en cascade de la fiche publique (`SalePublicCeilingCascade.tsx`)
// les importent d'ici : la cascade, lue par le navigateur, n'embarque ni le moteur ni les textes des
// régimes. Aucun import à l'exécution.
import type { FeeRegimeKey } from "@/lib/fee-regime-open";

export const VALUE_STEP_LABEL = "Valeur estimée du bien";
/** Marge des projets « habiter » et « louer » (« revendre » a la sienne, dans le moteur). */
export const SAFETY_MARGIN_STEP_LABEL = "Marge de sécurité";
/**
 * Le budget dont part le calcul du plafond, pas la somme du plafond et de ses postes : l'enchère est
 * ensuite arrondie vers le bas, l'addition tombe donc un peu en dessous.
 */
export const BUDGET_STEP_LABEL = "Budget total maximal";

/**
 * Libellé de la ligne des frais de chaque régime : le `feesStepLabel` de ses textes
 * (`fee-regime-definitions.ts`, `fee-regime-notary.ts`), recopié ici pour que la cascade ne charge pas
 * ces textes. `ceiling-step-labels.test.ts` vérifie que les deux restent identiques.
 */
const FEES_STEP_LABELS: Readonly<Partial<Record<FeeRegimeKey, string>>> = {
  tribunal: "Frais de la vente",
  notary_auction: "Frais de la vente",
  notary_online: "Frais de l’opération",
};

/**
 * Le libellé de la ligne des frais pour les régimes possibles d'une vente (`feeRegimeKeysForVenue`) :
 * celui du régime quand un seul libellé s'applique ; tant que le mode d'une vente notariale est inconnu,
 * les libellés réunis sous leur premier mot (« Frais de la vente ou de l’opération »). `null` : aucun
 * régime.
 */
export function feesStepLabelFor(keys: readonly FeeRegimeKey[]): string | null {
  const labels = [...new Set(keys.flatMap((key) => FEES_STEP_LABELS[key] ?? []))];
  if (labels.length <= 1) return labels[0] ?? null;
  const head = labels[0].split(" ")[0];
  if (!labels.every((label) => label.startsWith(`${head} `))) return labels.join(" ou ");
  return `${head} ${labels.map((label) => label.slice(head.length + 1)).join(" ou ")}`;
}
