/**
 * La démonstration de l'accueil : ce que le serveur calcule (`HomeDemo`, avec le moteur de l'enchère
 * plafond) et ce que les curseurs affichent (`HomeDemoControls`). Module sans calcul : le navigateur
 * ne reçoit ni le moteur ni l'exemple, seulement les résultats déjà calculés pour chaque réglage.
 */

/** Ancre de la section, visée par le bouton « Essayer sur l'exemple » du premier écran. */
export const HOME_DEMO_ANCHOR = "exemple";

/** Mention portée par la carte du calcul elle-même : elle reste visible sur une capture de la carte. */
export const HOME_DEMO_FICTION_LABEL = "Exemple fictif";

/** Avertissement placé à côté du calcul (avis juridique du 09/12/2026, texte à reprendre tel quel). */
export const HOME_DEMO_DISCLAIMER =
  "Calcul indicatif fondé sur les données publiques disponibles et sur vos hypothèses. Ni conseil juridique ou financier, ni recommandation d’enchérir, ni garantie de prix. Vérifiez les pièces et faites valider votre limite par votre avocat.";

/**
 * Une ligne du calcul : sa nature (`CeilingStep["kind"]` du moteur), puis le libellé, le montant
 * signé et l'explication, donnés par leur rang dans `HomeDemoData.texts` (les mêmes textes reviennent
 * d'un réglage à l'autre : ils ne sont envoyés qu'une fois).
 */
export type HomeDemoLine = readonly [
  kind: "start" | "add" | "minus" | "subtotal" | "result",
  label: number,
  amount: number,
  detail: number,
];

export type HomeDemoScenario = {
  /** Enchère plafond, mise en forme (rang dans `texts`). */
  limit: number;
  /** La phrase qui situe le plafond par rapport à la mise à prix (rang dans `texts`). */
  summary: number;
  lines: readonly HomeDemoLine[];
};

/** Un curseur : son libellé et ses positions (rangs dans `texts`), et la position de départ. */
export type HomeDemoSetting = {
  id: "works" | "margin" | "occupation";
  label: number;
  options: readonly number[];
  initial: number;
};

export type HomeDemoData = {
  texts: readonly string[];
  settings: readonly HomeDemoSetting[];
  /** Un calcul par combinaison de positions, rangé selon `homeDemoScenarioIndex`. */
  scenarios: readonly HomeDemoScenario[];
};

/**
 * Rang du calcul d'une combinaison de positions : le premier curseur varie le plus lentement (comme
 * des chiffres dont chaque curseur aurait sa propre base).
 */
export function homeDemoScenarioIndex(
  settings: readonly Pick<HomeDemoSetting, "options">[],
  positions: readonly number[],
): number {
  return settings.reduce(
    (index, setting, rank) => index * setting.options.length + (positions[rank] ?? 0),
    0,
  );
}
