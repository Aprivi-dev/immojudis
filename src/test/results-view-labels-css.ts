/**
 * jsdom ne charge pas la feuille de style : ce module pose ce que font, à une largeur donnée, les
 * classes des deux libellés de la bascule « Cartes / Liste » (« Tableau » à partir de lg). Un libellé
 * masqué ne compte pas dans le nom accessible : les tests trouvent le bouton par le nom qu'il porte
 * vraiment à cette largeur. Rend la fonction qui retire la règle.
 */
export function showResultsViewLabelsAt(width: "mobile" | "desktop"): () => void {
  const style = document.createElement("style");
  style.textContent =
    width === "desktop" ? ".lg\\:hidden{display:none}" : ".hidden.lg\\:inline{display:none}";
  document.head.append(style);
  return () => style.remove();
}
