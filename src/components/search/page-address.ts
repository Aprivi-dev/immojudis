import { useSearchParams } from "next/navigation";
import { useSyncExternalStore } from "react";
import type { HistoryMode } from "./search-page-state";

const readers = new Set<() => void>();
/** Dernière adresse écrite par la page : elle compte tant que le navigateur la montre. */
let written: string | null = null;

const currentAddress = () => `${window.location.pathname}${window.location.search}`;

/**
 * « Retour » compte aussi : fait avant que le routeur ait suivi une écriture, il le ramène à la requête
 * qu'il rend déjà. Le routeur ne rend alors rien, et la page garderait l'adresse quittée.
 */
function subscribe(reader: () => void) {
  readers.add(reader);
  window.addEventListener("popstate", reader);
  return () => {
    readers.delete(reader);
    window.removeEventListener("popstate", reader);
  };
}

/**
 * Écrit l'adresse ; `usePageQuery` la rend aussitôt. L'état `null` efface aussi la marque de fenêtre de
 * l'entrée (`useWindowHistoryEntry`).
 */
export function writeAddressNow(url: string, mode: HistoryMode) {
  if (mode === "push") window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
  written = currentAddress();
  readers.forEach((reader) => reader());
}

/**
 * Requête de l'adresse. Le routeur suit `history.pushState` dans une transition, donc un peu après : une
 * adresse que la page vient d'écrire se lit sans l'attendre, pour que le geste en cours parte d'elle.
 */
export function usePageQuery(): string {
  const routerQuery = useSearchParams().toString();
  return useSyncExternalStore(
    subscribe,
    () =>
      written !== null && written === currentAddress()
        ? new URLSearchParams(window.location.search).toString()
        : routerQuery,
    () => routerQuery,
  );
}
