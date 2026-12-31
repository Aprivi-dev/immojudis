import { useCallback, useEffect, useRef } from "react";

const VIEWPORT_WRITE_DELAY_MS = 520;

/**
 * Écriture de la zone de la carte dans l'adresse (« Rechercher en déplaçant la carte »), différée
 * jusqu'à la fin des déplacements : une seule en attente, remplacée par chaque nouveau déplacement.
 * Un « Retour » ou « Avancer » du navigateur l'abandonne : écrite après, elle réécrirait l'entrée
 * retrouvée, ou y remettrait la recherche quittée. Le démontage de la page l'abandonne aussi.
 * `applyPending` l'écrit sans attendre (« Liste » de la carte mobile).
 */
export function useViewportWrite() {
  const pendingRef = useRef<{ write: () => void; timer: number } | null>(null);
  const cancel = useCallback(() => {
    if (pendingRef.current) window.clearTimeout(pendingRef.current.timer);
    pendingRef.current = null;
  }, []);
  const applyPending = useCallback(() => {
    const pending = pendingRef.current;
    cancel();
    pending?.write();
  }, [cancel]);
  const schedule = useCallback(
    (write: () => void) => {
      cancel();
      pendingRef.current = {
        write,
        timer: window.setTimeout(applyPending, VIEWPORT_WRITE_DELAY_MS),
      };
    },
    [applyPending, cancel],
  );
  useEffect(() => {
    window.addEventListener("popstate", cancel);
    return () => {
      window.removeEventListener("popstate", cancel);
      cancel();
    };
  }, [cancel]);
  return { schedule, cancel, applyPending };
}
