import { useSearchParams } from "next/navigation";
import { useSyncExternalStore } from "react";
import type { HistoryMode } from "./search-page-state";

const readers = new Set<() => void>();
/** Dernière adresse écrite par la page : elle compte tant que le navigateur la montre. */
let written: string | null = null;

export const currentAddress = () => `${window.location.pathname}${window.location.search}`;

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

/** Marque de l'entrée ajoutée par la carte mobile (`useWindowHistoryEntry`). */
export const MOBILE_MAP_MARK = "mobileMap";

/**
 * Réécrit l'adresse de l'entrée courante, que la page lira par le routeur. La marque de fenêtre de l'entrée
 * (`useWindowHistoryEntry`) s'efface, sauf celle de la carte mobile restée ouverte.
 */
export function rewriteAddress(url: string) {
  const mark = window.history.state?.[MOBILE_MAP_MARK];
  const mapOpen = new URL(url, window.location.href).searchParams.get("map") === "true";
  window.history.replaceState(mark && mapOpen ? { [MOBILE_MAP_MARK]: mark } : null, "", url);
}

/** Écrit l'adresse ; `usePageQuery` la rend aussitôt. */
export function writeAddressNow(url: string, mode: HistoryMode) {
  if (mode === "push") window.history.pushState(null, "", url);
  else rewriteAddress(url);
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
