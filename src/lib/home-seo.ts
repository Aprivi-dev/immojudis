/**
 * Titre et description propres à l'accueil (avant, il reprenait `COMPANY_DESCRIPTION`, identique à
 * celle de `/a-propos` et du layout). Le titre garde en tête l'expression la plus cherchée de la
 * famille (« enchères immobilières », décision du propriétaire du 14/11/2026) ; `/sales` garde
 * « ventes immobilières aux enchères ». Depuis le 09/12/2026, le titre et la description portent la
 * question de l'accueil, « Jusqu'où enchérir ? Faites le calcul avant l'audience. » : un calcul
 * fait avec les hypothèses de l'utilisateur, jamais un avis sur ce qu'il doit enchérir (article 8
 * des conditions générales).
 *
 * Limites : titre à 60 caractères au plus, description de 120 à 155 (`editorial-metadata.test.ts`).
 * La description ne cite les notaires et l'État que lorsque leurs entrées sont affichées.
 */
export const HOME_TITLE = "Enchères immobilières : jusqu’où enchérir\u00a0? - Immojudis";

export function homeDescription(withNotaryAndState: boolean): string {
  return withNotaryAndState
    ? "Jusqu’où enchérir\u00a0? Faites le calcul avant l’audience : ventes aux enchères des tribunaux, des notaires et de l’État, pièces, frais et limite détaillée."
    : "Jusqu’où enchérir\u00a0? Faites le calcul avant l’audience : ventes immobilières aux enchères des tribunaux, points clés des pièces, frais et limite détaillée.";
}
