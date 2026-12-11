/**
 * Impression d'une liste de la fiche (« Mes questions pour l'avocat », « Ma liste pour la visite ») :
 * son bouton « Imprimer » la désigne sur `<html>` le temps de l'impression, et seule elle sort, avec
 * le titre de la vente (le `h1` de la page). Une impression lancée par le navigateur garde toute la
 * fiche. Le style se pose dans la liste (`<style>{printListStyle(id)}</style>`) : deux listes sur la
 * même page ne se masquent pas l'une l'autre.
 */

/**
 * Le style d'impression de la liste `id` : quand elle est désignée, tout élément qui ne la contient
 * pas, n'est pas dedans et n'est pas le titre de la vente est masqué (`display: none`, donc sans
 * pages blanches).
 */
export function printListStyle(id: string): string {
  const keep = `:not(#${id}):not(#${id} *):not(:has(#${id})):not(h1):not(h1 *):not(:has(h1))`;
  return `@media print{html[data-print-list="${id}"] body *${keep}{display:none!important}}`;
}

/**
 * Imprime la liste `id` seule, ses rubriques repliées ouvertes. La désignation est retirée après
 * l'impression.
 */
export function printList(id: string) {
  const root = document.documentElement;
  document
    .getElementById(id)
    ?.querySelectorAll("details")
    .forEach((details) => {
      details.open = true;
    });
  root.dataset.printList = id;
  window.addEventListener("afterprint", () => delete root.dataset.printList, { once: true });
  window.print();
}
