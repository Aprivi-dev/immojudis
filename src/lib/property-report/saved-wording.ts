import { stringOrNumberValue } from "@/lib/guards";
import {
  DEVIATION_CHECKPOINT_KEY,
  DEVIATION_CHECKPOINT_LABEL,
} from "@/lib/valuation-checkpoint-label";

const HEAVY_WORKS_IMPACT =
  "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber tout l’écart avec le marché.";

/**
 * Textes qu'une version antérieure du code a enregistrés dans les rapports, et ce que le code écrit
 * à leur place aujourd'hui. Le PDF et le lien partagé les affichent dans les mots courants, sans
 * réécrire le rapport stocké. Seule une phrase entière reconnue est remplacée : un texte inconnu reste
 * tel quel. Aucune de ces phrases ne porte de nombre : la correspondance est exacte. La seule phrase
 * qui en porte un a son gabarit à part (`currentNoRetainedSummary`).
 */
const CURRENT_PHRASES: ReadonlyMap<string, string> = new Map([
  // Audit de valorisation : limite d'un audit sans estimation.
  [
    "Sans référence marché, toute décote apparente reste indicative.",
    "Sans référence marché, tout écart avec le marché reste indicatif.",
  ],
  // Audit de valorisation : actions des contrôles, recopiées dans les actions de l'audit.
  [
    "Augmenter la décote de sécurité ou segmenter le périmètre.",
    "Augmenter la marge de sécurité ou segmenter le périmètre.",
  ],
  [
    "Compléter ces données avant de qualifier la décote apparente.",
    "Compléter ces données avant de comparer la mise à prix à la médiane DVF.",
  ],
  [
    "Revoir la stratégie : la mise à prix ne présente pas de décote apparente.",
    "Revoir le scénario : la mise à prix dépasse déjà la médiane DVF.",
  ],
  // Audit de valorisation : impact d'une estimation exploitable.
  [
    "Utiliser la médiane comme repère, mais appliquer une décote de prudence avant le plafond.",
    "Utiliser la médiane comme repère, mais prévoir une marge de sécurité avant le plafond.",
  ],
  // Travaux : impact de gros travaux, avant et après le passage à « enchère plafond ».
  [
    "Ne pas fixer la mise maximale sans devis ou visite technique : le coût complet peut absorber toute la décote.",
    HEAVY_WORKS_IMPACT,
  ],
  [
    "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber toute la décote.",
    HEAVY_WORKS_IMPACT,
  ],
  // Quartier : impact d'un quartier décrit.
  [
    "Croiser marché, services, façade/rue et signaux source pour ajuster décote, liquidité et stratégie de plafond.",
    "Croiser marché, services, façade/rue et signaux source pour ajuster valeur, liquidité et stratégie de plafond.",
  ],
  // Plafond : étape d'un bien loué.
  ["Décote du bien loué", "Réduction pour bien loué"],
]);

/**
 * Comparables actifs (`active-comparables-analysis.ts`) : résumé d'une recherche sans bien retenu,
 * « N candidat(s) dans "périmètre". » suivi d'une fin aujourd'hui raccourcie. Le début, qui porte le
 * nombre et le périmètre, est gardé ; seule la fin connue est remplacée.
 */
const NO_RETAINED_SUMMARY_START = /^\d+ candidat\(s\) dans ".*"\.$/;
const LEGACY_NO_RETAINED_SUMMARY_END =
  " Aucun bien retenu selon les critères de comparaison ; aucune référence recommandée.";
const NO_RETAINED_SUMMARY_END = " Aucun bien retenu selon les critères de comparaison.";

function currentNoRetainedSummary(value: string): string | undefined {
  if (!value.endsWith(LEGACY_NO_RETAINED_SUMMARY_END)) return undefined;
  const start = value.slice(0, -LEGACY_NO_RETAINED_SUMMARY_END.length);
  return NO_RETAINED_SUMMARY_START.test(start) ? start + NO_RETAINED_SUMMARY_END : undefined;
}

/**
 * Un instantané enregistré (analyse, plafond) dans les mots courants : chaque texte égal à une
 * phrase de `CURRENT_PHRASES`, ou qui suit l'ancien résumé des comparables actifs, est remplacé, à
 * toute profondeur ; le reste est rendu tel quel.
 */
export function inCurrentWording(value: unknown): unknown {
  if (typeof value === "string") {
    return CURRENT_PHRASES.get(value) ?? currentNoRetainedSummary(value) ?? value;
  }
  if (Array.isArray(value)) return value.map(inCurrentWording);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, inCurrentWording(item)]),
    );
  }
  return value;
}

const LEGACY_DEVIATION_CHECKPOINT_LABEL = "Décote vs marché";

/**
 * Libellé affiché d'un point de contrôle de l'audit enregistré : le libellé courant pour le contrôle
 * d'écart, reconnu à sa clé ou, pour un point sans clé (les points à risque, `riskFlags`, n'enregistrent
 * que le libellé), à son ancien libellé ; le libellé enregistré pour les autres.
 */
export function savedCheckpointLabel(checkpoint: Record<string, unknown>): string {
  const key = stringOrNumberValue(checkpoint.key, "");
  if (key === DEVIATION_CHECKPOINT_KEY) return DEVIATION_CHECKPOINT_LABEL;
  const label = stringOrNumberValue(checkpoint.label, "");
  return !key && label === LEGACY_DEVIATION_CHECKPOINT_LABEL ? DEVIATION_CHECKPOINT_LABEL : label;
}
