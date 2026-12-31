import { useCallback, useEffect, useRef } from "react";
import type { SalesSearchParams } from "@/lib/search/search-url-state";
import { currentAddress, MOBILE_MAP_MARK, usePageQuery, writeAddressNow } from "./page-address";
import type { HistoryMode } from "./search-page-state";
import { useWindowHistoryEntry, type WindowEntryMark } from "./use-window-history-entry";

/** L'entrée de la carte ouverte et son adresse du moment ; `null` si la carte n'en a pas ajouté. */
function openedEntry(): (WindowEntryMark & { now: string }) | null {
  const mark: WindowEntryMark | undefined = window.history.state?.[MOBILE_MAP_MARK];
  return mark ? { ...mark, now: currentAddress() } : null;
}

function withoutMap(address: string): string {
  const url = new URL(address, window.location.href);
  url.searchParams.delete("map");
  return `${url.pathname}${url.search}`;
}

/**
 * Carte mobile ouverte ou non : elle suit `?map=true` de l'adresse. L'ouvrir ajoute une entrée à
 * l'historique, que « Retour » et le bouton « Liste » défont. Un critère choisi sur la carte reste à sa
 * fermeture et devient une étape de l'historique, comme dans `usePageWindow` ; mais la carte, elle, se
 * retrouve ouverte au retour d'une fiche. Une adresse ouverte directement sur la carte se referme sans
 * quitter la page.
 * `mapInAddress` : faux sur écran large, où la carte n'est pas une fenêtre.
 * `applyPending` : écrit le déplacement encore en attente, pour que « Liste » ne le perde pas.
 */
export function useMobileMap(
  mapInAddress: SalesSearchParams["map"],
  updateSearch: (patch: Partial<SalesSearchParams>, mode?: HistoryMode) => void,
  applyPending: () => void,
) {
  const entry = useWindowHistoryEntry(MOBILE_MAP_MARK);
  const query = usePageQuery();
  // Relue à chaque adresse : quand « Retour » prévient la page, l'entrée quittée n'est plus lisible.
  const openedRef = useRef<ReturnType<typeof openedEntry>>(null);
  useEffect(() => {
    openedRef.current = mapInAddress ? openedEntry() : null;
  }, [mapInAddress, query]);

  const openMap = useCallback(() => {
    entry.add(() => updateSearch({ map: true }, "push"));
  }, [entry, updateSearch]);
  const closeMap = useCallback(() => {
    applyPending();
    const opened = openedEntry();
    if (opened && opened.now === opened.at && entry.undo()) return;
    writeAddressNow(withoutMap(currentAddress()), "replace");
  }, [applyPending, entry]);
  useEffect(() => {
    if (mapInAddress) entry.resume();
    else entry.release();
  }, [entry, mapInAddress]);

  useEffect(() => {
    const keepChoiceOnBack = () => {
      const left = openedRef.current;
      openedRef.current = null;
      if (!left || left.now === left.at || currentAddress() !== left.from) return;
      writeAddressNow(withoutMap(left.now), "push");
    };
    // Avant l'écouteur du routeur, comme dans `usePageWindow`.
    window.addEventListener("popstate", keepChoiceOnBack, true);
    return () => window.removeEventListener("popstate", keepChoiceOnBack, true);
  }, []);

  return { open: Boolean(mapInAddress), openMap, closeMap };
}
