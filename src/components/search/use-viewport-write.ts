import { useCallback, useEffect, useRef } from "react";

const VIEWPORT_WRITE_DELAY_MS = 520;

/**
 * Écriture de la zone de la carte dans l'adresse (« Rechercher en déplaçant la carte »), différée
 * jusqu'à la fin des déplacements : une seule en attente, remplacée par chaque nouveau déplacement.
 * Un « Retour » ou « Avancer » du navigateur (« Liste » de la carte mobile revient aussi en arrière)
 * l'abandonne : écrite après, elle réécrirait l'entrée retrouvée, ou y remettrait la recherche
 * quittée. Le démontage de la page l'abandonne aussi.
 */
export function useViewportWrite() {
  const timerRef = useRef<number | null>(null);
  const cancel = useCallback(() => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
  }, []);
  const schedule = useCallback(
    (write: () => void) => {
      cancel();
      timerRef.current = window.setTimeout(write, VIEWPORT_WRITE_DELAY_MS);
    },
    [cancel],
  );
  useEffect(() => {
    window.addEventListener("popstate", cancel);
    return () => {
      window.removeEventListener("popstate", cancel);
      cancel();
    };
  }, [cancel]);
  return { schedule, cancel };
}
