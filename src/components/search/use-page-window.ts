import { useCallback, useEffect, useRef, useState } from "react";
import { writeAddressNow } from "./page-address";
import type { HistoryMode } from "./search-page-state";
import { useWindowHistoryEntry } from "./use-window-history-entry";

/**
 * Fenêtre de la page (filtres ou comparateur), une seule à la fois. Avec `closedByBack`, l'ouvrir ajoute
 * une entrée à l'historique et « Retour » la referme en gardant les critères choisis dedans : ils
 * remplacent l'adresse de cette entrée tant que la fenêtre est ouverte, et deviennent une étape de
 * l'historique à sa fermeture. Un changement de critère s'écrit donc par `writePageAddress` ; les retouches
 * de l'adresse sans critère (forme canonique, `comparer`, demande d'alerte) n'y passent pas.
 * Une page quittée fenêtre ouverte (lien, rechargement) revient sans elle : l'entrée restée sans critère
 * est défaite à l'arrivée, pour que « Retour » ne s'y arrête pas.
 * `applyPending` : écrit le critère encore en attente, pour qu'une fermeture ne le perde pas.
 */
export function usePageWindow<Name extends string>(
  closedByBack: boolean,
  applyPending: () => void,
) {
  const [openedWindow, setOpened] = useState<Name | null>(null);
  const entry = useWindowHistoryEntry("pageWindow");
  const addressRef = useRef({ before: "", now: "", left: false });

  const openWindow = useCallback(
    (name: Name) => {
      if (closedByBack && !entry.isOwn()) {
        const address = `${window.location.pathname}${window.location.search}`;
        addressRef.current = { before: address, now: address, left: false };
        entry.add(() => window.history.pushState(null, ""));
      }
      setOpened(name);
    },
    [closedByBack, entry],
  );

  const closeWindow = useCallback(() => {
    applyPending();
    setOpened(null);
    if (addressRef.current.now === addressRef.current.before) entry.undo();
    else entry.release();
  }, [applyPending, entry]);

  const writePageAddress = useCallback(
    (url: string, mode: HistoryMode) => {
      if (!entry.isOwn()) return writeAddressNow(url, mode);
      addressRef.current.now = url;
      if (!addressRef.current.left) writeAddressNow(url, "replace");
    },
    [entry],
  );

  const arrivedRef = useRef(false);
  useEffect(() => {
    // Une seule fois : le mode strict de React rejoue l'effet, et un second retour quitterait la page.
    if (arrivedRef.current) return;
    arrivedRef.current = true;
    if (entry.resume()) entry.undo();
  }, [entry]);

  useEffect(() => {
    const closeOnBack = () => {
      if (!entry.isOwn()) return;
      // L'entrée de la fenêtre est déjà quittée : le critère en attente se retient, sans s'écrire ici.
      addressRef.current.left = true;
      applyPending();
      entry.release();
      setOpened(null);
      const { before, now } = addressRef.current;
      if (now !== before) writeAddressNow(now, "push");
    };
    // Avant l'écouteur du routeur, qui lirait sinon l'adresse d'avant les critères choisis.
    window.addEventListener("popstate", closeOnBack, true);
    return () => window.removeEventListener("popstate", closeOnBack, true);
  }, [applyPending, entry]);

  return { openedWindow, openWindow, closeWindow, writePageAddress };
}
