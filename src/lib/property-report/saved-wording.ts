import { BUDGET_STEP_LABEL } from "@/lib/ceiling-step-labels";
import { dpeSummary, isDpeImpactLevel } from "@/lib/dpe-analysis";
import { documentReadingLabel } from "@/lib/format/documents";
import { stringOrNumberValue } from "@/lib/guards";
import { comparableModeLabel, isComparableMode } from "@/lib/market-comparables-analysis";
import { shownSourceName } from "@/lib/source-field-text";
import {
  DEVIATION_CHECKPOINT_KEY,
  DEVIATION_CHECKPOINT_LABEL,
} from "@/lib/valuation-checkpoint-label";

const HEAVY_WORKS_IMPACT =
  "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber tout l’écart avec le marché.";

const NO_RISK_FOUND =
  "Ce rapport ne contient aucun risque relevé automatiquement dans les pièces. Cela ne veut pas dire qu’il n’y en a pas : la lecture complète des pièces reste indispensable.";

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
  // Plafond : étape du budget de départ.
  ["Coût total maximal", BUDGET_STEP_LABEL],
  // Services de proximité : action sur les services mentionnés.
  [
    "Vérifier les services mentionnés dans une source POI avant de les utiliser dans la décision.",
    "Vérifier sur une carte les services mentionnés avant de les utiliser dans la décision.",
  ],
  // Sources et limites : phrases enregistrées sans accents.
  ["A confirmer", "À confirmer"],
  [
    "Signal urbanisme, permis ou servitude rattache a la vente.",
    "Signal urbanisme, permis ou servitude rattaché à la vente.",
  ],
  [
    "Le signal doit etre recoupe avec le PLU, le cahier des conditions et les pieces officielles.",
    "Le signal doit être recoupé avec le PLU, le cahier des conditions et les pièces officielles.",
  ],
  ["Diagnostic energetique rattache a la vente.", "Diagnostic énergétique rattaché à la vente."],
  [
    "Le rattachement ADEME doit etre recoupe avec le diagnostic joint au dossier et l'adresse exacte du bien.",
    "Le rattachement ADEME doit être recoupé avec le diagnostic joint au dossier et l'adresse exacte du bien.",
  ],
  [
    "Parcelle rattachee depuis la localisation geocodee.",
    "Parcelle rattachée depuis la localisation géocodée.",
  ],
  [
    "Le rattachement par point geocode doit etre recoupe avec le plan cadastral et les pieces officielles.",
    "Le rattachement par point géocodé doit être recoupé avec le plan cadastral et les pièces officielles.",
  ],
  [
    "La fiche doit etre relue dans sa version officielle avant toute decision.",
    "La fiche doit être relue dans sa version officielle avant toute décision.",
  ],
  ["Source complementaire", "Source complémentaire"],
  ["Source collectee", "Source collectée"],
  [
    "URL rattachee a la meme vente ou a une observation source.",
    "Adresse rattachée à la même vente ou à une autre publication.",
  ],
  [
    "Les doublons ou observations multiples peuvent diverger et doivent etre recoupes.",
    "Les doublons ou observations multiples peuvent diverger et doivent être recoupés.",
  ],
  [
    "Une surface erronnee modifie le prix au metre carre, les comparables et l’enchère plafond.",
    "Une surface erronée modifie le prix au mètre carré, les comparables et l’enchère plafond.",
  ],
  [
    "Le contenu doit etre confronte au document officiel complet et a ses annexes.",
    "Le contenu doit être confronté au document officiel complet et à ses annexes.",
  ],
  [
    "Ce point d'attention doit etre qualifie et chiffre avec les pieces officielles.",
    "Ce point d'attention doit être qualifié et chiffré avec les pièces officielles.",
  ],
  ["Estimation marche", "Estimation de marché"],
  ["Comparables de marche", "Comparables de marché"],
  [
    "Les references de marche ne captent pas toutes les qualites, defauts, travaux ou contraintes propres au bien.",
    "Les références de marché ne captent pas toutes les qualités, défauts, travaux ou contraintes propres au bien.",
  ],
  [
    "Les donnees environnementales sont indicatives et ne remplacent pas les diagnostics ni les risques locaux officiels.",
    "Les données environnementales sont indicatives et ne remplacent pas les diagnostics ni les risques locaux officiels.",
  ],
  [
    "L'estimation marche n'a pas pu etre calculee faute de localisation ou surface exploitable.",
    "L'estimation de marché n'a pas pu être calculée, faute de localisation ou de surface exploitable.",
  ],
  [
    "L'echantillon de comparables est faible : la fourchette de valeur doit etre consideree comme fragile.",
    "L'échantillon de comparables est faible : la fourchette de valeur doit être considérée comme fragile.",
  ],
  [
    "La surface retenue n'est pas encore rattachee a une preuve structuree.",
    "La surface retenue n'est pas encore rattachée à une preuve structurée.",
  ],
  [
    "Aucun risque structure n'est disponible : la revue des pieces reste indispensable.",
    NO_RISK_FOUND,
  ],
  [
    "Aucun risque structuré n'est disponible : la revue des pièces reste indispensable.",
    NO_RISK_FOUND,
  ],
  // Écart au marché d'un bien occupé ou d'occupation inconnue.
  [
    "Bien occupé : l’écart avec la valeur estimée n’est pas indiqué, car cette valeur s’appuie sur des ventes de biens libres.",
    "Bien occupé : l’écart avec la valeur estimée n’est pas indiqué, car cette valeur ne tient pas compte de l’occupation.",
  ],
  [
    "Occupation du bien non précisée : l’écart avec la valeur estimée n’est pas indiqué, car cette valeur s’appuie sur des ventes de biens libres.",
    "Occupation du bien non précisée : l’écart avec la valeur estimée n’est pas indiqué, car cette valeur ne tient pas compte de l’occupation.",
  ],
]);

/** Champs d'une analyse qui portent une provenance ; ailleurs, « Données source… » est un texte. */
const PROVENANCE_KEY = /^sources?(?:Name)?$/;

/**
 * Phrases enregistrées avec un code au milieu : seule la phrase entière, avec un code que le code
 * d'alors écrivait, est reconnue. Un état de lecture et une provenance ne le sont que dans leur champ
 * (`key`) : un extrait de l'annonce peut dire « Statut libre ».
 */
function currentCodedPhrase(value: string, key: string): string | undefined {
  const dpe = /^DPE ([A-G]) · impact (\w+) · (\d+) indices? diagnostic\.$/.exec(value);
  if (dpe && isDpeImpactLevel(dpe[2])) return dpeSummary(dpe[1], dpe[2], Number(dpe[3]));
  const status = key === "confidenceLabel" ? /^Statut ([a-z_]+)$/.exec(value) : null;
  if (status) return documentReadingLabel(status[1]);
  const market = /^(\d+ comparables?, rayon \d+ m), mode ([a-z_]+)\.$/.exec(value);
  if (market && isComparableMode(market[2])) {
    return `${market[1]}, ${comparableModeLabel(market[2]).toLowerCase()}.`;
  }
  return PROVENANCE_KEY.test(key) ? shownSourceName(value) : undefined;
}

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
 * toute profondeur ; le reste est rendu tel quel. `key` : le champ où se trouve la valeur.
 */
export function inCurrentWording(value: unknown, key = ""): unknown {
  return mapTexts(
    value,
    (text, field) =>
      CURRENT_PHRASES.get(text) ??
      currentCodedPhrase(text, field) ??
      currentNoRetainedSummary(text) ??
      text,
    key,
  );
}

/**
 * La phrase remplacée ; `undefined` : phrase inconnue de `find`. Les points de `legalAttentionPoints`,
 * écrits « libellé : consigne », y sont lus en deux parties ; un extrait ailleurs ne l'est jamais.
 */
export function rewrittenPhrase(
  text: string,
  key: string,
  find: (phrase: string) => string | undefined,
): string | undefined {
  const phrase = find(text);
  if (phrase || key !== "legalAttentionPoints") return phrase;
  const [label, ...rest] = text.split(" : ");
  const action = find(rest.join(" : "));
  return action && `${find(label) ?? label} : ${action}`;
}

/** La valeur, chacun de ses textes réécrit à toute profondeur ; `key` : le champ où il se trouve. */
export function mapTexts(
  value: unknown,
  rewrite: (text: string, key: string) => string,
  key = "",
): unknown {
  if (typeof value === "string") return rewrite(value, key);
  if (Array.isArray(value)) return value.map((item) => mapTexts(item, rewrite, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [name, mapTexts(item, rewrite, name)]),
    );
  }
  return value;
}

/** Le statut affiché d'un contrôle volontairement non indiqué (`withheld`), à la place du sien. */
export const WITHHELD_CHECKPOINT_STATUS = "Non indiqué";

export const LEGACY_DEVIATION_CHECKPOINT_LABEL = "Décote vs marché";

/**
 * Libellé affiché d'un point de contrôle de l'audit enregistré : le libellé courant pour le contrôle
 * d'écart, reconnu à sa clé ou, pour un point sans clé (les points à risque, `riskFlags`, n'enregistrent
 * que le libellé), à son ancien libellé ; le libellé enregistré pour les autres.
 */
export function savedCheckpointLabel(checkpoint: Record<string, unknown>): string {
  const key = stringOrNumberValue(checkpoint.key, "");
  const label = stringOrNumberValue(checkpoint.label, "");
  const deviation = key === DEVIATION_CHECKPOINT_KEY;
  return (deviation && !label) ||
    ((deviation || !key) && label === LEGACY_DEVIATION_CHECKPOINT_LABEL)
    ? DEVIATION_CHECKPOINT_LABEL
    : label;
}
