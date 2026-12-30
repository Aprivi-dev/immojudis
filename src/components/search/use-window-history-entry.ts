import { useMemo, useRef } from "react";

/**
 * L'entrée d'historique qu'une fenêtre ajoute en s'ouvrant, pour que « Retour » la referme. La refermer
 * autrement défait cette entrée (au lieu d'en empiler une), mais seulement si la fenêtre l'a ajoutée.
 */
export function useWindowHistoryEntry() {
  const ownRef = useRef(false);
  return useMemo(
    () => ({
      isOwn: () => ownRef.current,
      add: (write: () => void) => {
        ownRef.current = true;
        write();
      },
      /** L'entrée reste dans l'historique, ou n'y est plus : elle n'est plus à défaire. */
      release: () => {
        ownRef.current = false;
      },
      /** Faux s'il n'y a pas d'entrée à défaire. */
      undo: () => {
        if (!ownRef.current) return false;
        ownRef.current = false;
        window.history.back();
        return true;
      },
    }),
    [],
  );
}
