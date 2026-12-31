import { useMemo, useRef } from "react";
import { currentAddress } from "./page-address";

/** Ce que garde la marque : l'adresse d'avant l'ouverture, et celle que l'ouverture a écrite. */
export type WindowEntryMark = { from: string; at: string };

/**
 * L'entrée d'historique qu'une fenêtre ajoute en s'ouvrant, pour que « Retour » la referme. La refermer
 * autrement défait cette entrée (au lieu d'en empiler une), mais seulement si la fenêtre l'a ajoutée.
 * `mark` : posée dans l'état de l'entrée, elle la fait reconnaître quand la page la retrouve (page quittée
 * puis « Retour », rechargement, « Avancer »).
 */
export function useWindowHistoryEntry(mark: string) {
  const ownRef = useRef(false);
  return useMemo(() => {
    /** L'entrée courante est celle d'une ouverture passée : elle redevient à défaire. */
    const resume = () => {
      if (window.history.state?.[mark]) ownRef.current = true;
      return ownRef.current;
    };
    return {
      isOwn: () => ownRef.current,
      resume,
      add: (write: () => void) => {
        if (resume()) return;
        ownRef.current = true;
        const from = currentAddress();
        write();
        const written: WindowEntryMark = { from, at: currentAddress() };
        window.history.replaceState({ ...window.history.state, [mark]: written }, "");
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
    };
  }, [mark]);
}
