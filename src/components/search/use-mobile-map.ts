import { useCallback, useEffect, useRef, useState } from "react";
import type { SalesSearchParams } from "@/lib/search/search-url-state";
import type { HistoryMode } from "./search-page-state";

/**
 * Carte mobile ouverte ou non : elle suit `?map=true` de l'adresse. L'ouvrir ajoute une entrée à
 * l'historique, « Retour » la referme. La refermer par le bouton « Liste » défait cette entrée (au
 * lieu d'en empiler une) quand c'est nous qui l'avons ajoutée ; une adresse ouverte directement sur
 * la carte se referme sans quitter la page.
 */
export function useMobileMap(
  mapInAddress: SalesSearchParams["map"],
  updateSearch: (patch: Partial<SalesSearchParams>, mode?: HistoryMode) => void,
) {
  const [open, setOpen] = useState(Boolean(mapInAddress));
  useEffect(() => {
    setOpen(Boolean(mapInAddress));
  }, [mapInAddress]);

  const openedByUsRef = useRef(false);
  const openMap = useCallback(() => {
    openedByUsRef.current = true;
    updateSearch({ map: true }, "push");
  }, [updateSearch]);
  const closeMap = useCallback(() => {
    if (openedByUsRef.current) {
      openedByUsRef.current = false;
      window.history.back();
      return;
    }
    updateSearch({ map: false });
  }, [updateSearch]);
  useEffect(() => {
    if (!mapInAddress) openedByUsRef.current = false;
  }, [mapInAddress]);

  return { open, openMap, closeMap };
}
