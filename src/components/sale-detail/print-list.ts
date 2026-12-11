import { VISIT_CHECKLIST_ID } from "@/components/sale-detail/sale-detail-anchors";

/**
 * Impression d'une liste de la fiche (« Mes questions pour l'avocat », « Ma liste pour la visite ») :
 * son bouton « Imprimer » la désigne sur `<html>` le temps de l'impression, et seule elle sort, avec
 * le titre de la vente (le `h1` de la page). Une impression lancée par le navigateur garde toute la
 * fiche. Le style se pose dans la liste (`<style>{printListStyle(id)}</style>`) : deux listes sur la
 * même page ne se masquent pas l'une l'autre.
 */

/** Les listes imprimables seules : leur id est aussi leur ancre. */
export type PrintListId = "questions-avocat" | typeof VISIT_CHECKLIST_ID;

/**
 * Le style d'impression de la liste `id` : quand elle est désignée, tout élément qui ne la contient
 * pas, n'est pas dedans et n'est pas le titre de la vente est masqué (`display: none`, donc sans
 * pages blanches).
 */
export function printListStyle(id: PrintListId): string {
  const keep = `:not(#${id}):not(#${id} *):not(:has(#${id})):not(h1):not(h1 *):not(:has(h1))`;
  return `@media print{html[data-print-list="${id}"] body *${keep}{display:none!important}}`;
}

/** L'impression en cours : sa liste et ce qui la termine. */
let printing: { id: PrintListId; end: () => void } | null = null;

/** La liste `id` est désignée pour l'impression : ce qui s'y ouvre alors n'est pas un geste du lecteur. */
export function isPrintingList(id: PrintListId): boolean {
  return printing?.id === id;
}

/**
 * Termine l'impression de la liste `id` si c'est elle qui est désignée : à poser au démontage de la
 * liste, pour qu'elle ne laisse pas `data-print-list` derrière elle.
 */
export function releasePrintList(id: PrintListId) {
  if (printing?.id === id) printing.end();
}

/**
 * Imprime la liste `id` seule, ses rubriques repliées ouvertes. Après l'impression, la désignation
 * est retirée et les rubriques ouvertes pour elle se replient. `afterprint` ne vient pas toujours
 * (certains navigateurs mobiles) : la fin de l'impression se lit aussi quand le média `print` cesse
 * de s'appliquer, et au premier geste (`pointerdown`) ou retour du focus sur la page qui suit.
 */
export function printList(id: PrintListId) {
  printing?.end();
  const root = document.documentElement;
  const opened = [...(document.getElementById(id)?.querySelectorAll("details") ?? [])].filter(
    (details) => !details.open,
  );
  const media = typeof window.matchMedia === "function" ? window.matchMedia("print") : null;
  const onMediaChange = (event: MediaQueryListEvent) => {
    if (!event.matches) end();
  };
  const end = () => {
    window.removeEventListener("afterprint", end);
    window.removeEventListener("pointerdown", end, true);
    window.removeEventListener("focus", end);
    media?.removeEventListener?.("change", onMediaChange);
    if (root.dataset.printList === id) delete root.dataset.printList;
    for (const details of opened) details.open = false;
    if (printing?.end === end) printing = null;
  };
  printing = { id, end };
  for (const details of opened) details.open = true;
  root.dataset.printList = id;
  window.addEventListener("afterprint", end);
  window.addEventListener("pointerdown", end, true);
  window.addEventListener("focus", end);
  media?.addEventListener?.("change", onMediaChange);
  window.print();
}
