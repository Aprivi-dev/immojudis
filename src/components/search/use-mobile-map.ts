import { useCallback, useEffect } from "react";
import type { SalesSearchParams } from "@/lib/search/search-url-state";
import type { HistoryMode } from "./search-page-state";
import { useWindowHistoryEntry } from "./use-window-history-entry";

/**
 * Carte mobile ouverte ou non : elle suit `?map=true` de l'adresse. L'ouvrir ajoute une entrée à
 * l'historique, « Retour » la referme, et le bouton « Liste » défait cette entrée ; une adresse ouverte
 * directement sur la carte se referme sans quitter la page.
 */
export function useMobileMap(
  mapInAddress: SalesSearchParams["map"],
  updateSearch: (patch: Partial<SalesSearchParams>, mode?: HistoryMode) => void,
) {
  const entry = useWindowHistoryEntry("mobileMap");
  const openMap = useCallback(() => {
    entry.add(() => updateSearch({ map: true }, "push"));
  }, [entry, updateSearch]);
  const closeMap = useCallback(() => {
    if (!entry.undo()) updateSearch({ map: false });
  }, [entry, updateSearch]);
  useEffect(() => {
    if (mapInAddress) entry.resume();
    else entry.release();
  }, [entry, mapInAddress]);

  return { open: Boolean(mapInAddress), openMap, closeMap };
}
