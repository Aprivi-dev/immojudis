import { useCallback, useEffect, useRef, useState } from "react";
import type { HistoryMode } from "./search-page-state";
import { useWindowHistoryEntry } from "./use-window-history-entry";

/**
 * Fenêtre de la page (filtres ou comparateur), une seule à la fois. Avec `closedByBack`, l'ouvrir ajoute
 * une entrée à l'historique et « Retour » la referme en gardant les critères choisis dedans : ils
 * remplacent l'adresse de cette entrée tant que la fenêtre est ouverte, et deviennent une étape de
 * l'historique à sa fermeture. Toute écriture de l'adresse passe donc par `writePageAddress`.
 */
export function usePageWindow<Name extends string>(closedByBack: boolean) {
  const [openedWindow, setOpened] = useState<Name | null>(null);
  const entry = useWindowHistoryEntry();
  const addressRef = useRef({ before: "", now: "" });

  const openWindow = useCallback(
    (name: Name) => {
      if (closedByBack && !entry.isOwn()) {
        const address = `${window.location.pathname}${window.location.search}`;
        addressRef.current = { before: address, now: address };
        entry.add(() => window.history.pushState(null, ""));
      }
      setOpened(name);
    },
    [closedByBack, entry],
  );

  const closeWindow = useCallback(() => {
    setOpened(null);
    if (addressRef.current.now === addressRef.current.before) entry.undo();
    else entry.release();
  }, [entry]);

  const writePageAddress = useCallback(
    (url: string, mode: HistoryMode) => {
      if (entry.isOwn()) addressRef.current.now = url;
      if (mode === "push" && !entry.isOwn()) window.history.pushState(null, "", url);
      else window.history.replaceState(null, "", url);
    },
    [entry],
  );

  useEffect(() => {
    const closeOnBack = () => {
      if (!entry.isOwn()) return;
      entry.release();
      setOpened(null);
      const { before, now } = addressRef.current;
      if (now !== before) window.history.pushState(null, "", now);
    };
    window.addEventListener("popstate", closeOnBack);
    return () => window.removeEventListener("popstate", closeOnBack);
  }, [entry]);

  return { openedWindow, openWindow, closeWindow, writePageAddress };
}
