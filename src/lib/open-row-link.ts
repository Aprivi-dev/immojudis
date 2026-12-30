import type { MouseEvent } from "react";

/**
 * Clic n'importe où sur une ligne de liste : ouvre le lien principal de la ligne, marqué
 * `data-row-link` (Ctrl, Cmd et Maj compris). Un lien étiré sur la ligne empêcherait de sélectionner
 * son texte. Les autres liens, boutons et champs de la ligne gardent leur clic, et le clavier passe
 * par le lien lui-même.
 */
export function openRowLink(event: MouseEvent<HTMLElement>) {
  const row = event.currentTarget;
  const target = event.target as Element;
  // Une fenêtre ouverte depuis la ligne (retrait d'un favori) remonte ses clics jusqu'ici.
  if (!row.contains(target) || target.closest("a, button, input, select, label, summary")) return;
  if (window.getSelection()?.toString()) return;
  const { ctrlKey, metaKey, shiftKey } = event;
  row.querySelector("a[data-row-link]")?.dispatchEvent(
    new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      ctrlKey,
      metaKey,
      shiftKey,
    }),
  );
}
