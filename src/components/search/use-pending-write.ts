import { useCallback, useDeferredValue, useEffect, useRef } from "react";
import { flushSync } from "react-dom";

/**
 * Écriture différée de l'adresse, une seule en attente. Ce qui attend s'applique avant l'action
 * suivante : tout clic l'écrit et rend la page avant son propre effet, qui part ainsi de la recherche
 * que les champs montrent (carte, critère retiré, lien, connexion).
 */
export function usePendingWrite() {
  const pendingRef = useRef<{ write: () => void; timer: number } | null>(null);

  const applyPending = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    window.clearTimeout(pending.timer);
    pending.write();
  }, []);

  /** Renvoie l'annulation. */
  const writeLater = useCallback(
    (write: () => void, delayMs: number) => {
      const pending = { write, timer: window.setTimeout(applyPending, delayMs) };
      pendingRef.current = pending;
      return () => {
        window.clearTimeout(pending.timer);
        if (pendingRef.current === pending) pendingRef.current = null;
      };
    },
    [applyPending],
  );

  useEffect(() => {
    const applyBeforeClick = () => {
      if (pendingRef.current) flushSync(applyPending);
    };
    window.addEventListener("click", applyBeforeClick, true);
    return () => window.removeEventListener("click", applyBeforeClick, true);
  }, [applyPending]);

  return { writeLater, applyPending };
}

/**
 * Lignes provisoires à refiltrer, une fois passé le clic qui a écrit la recherche : la vente cliquée
 * reste ainsi en place jusqu'à son propre effet.
 */
export function usePlaceholderAfterClick(isPlaceholder: boolean): boolean {
  const settled = useDeferredValue(isPlaceholder);
  return isPlaceholder && settled;
}
