import { useEffect, useRef, useSyncExternalStore } from "react";
import { SALES_PAGINATION_ID, SALES_RESULTS_ID, SALE_CARD_ANCHOR_PREFIX } from "@/lib/navigation";
import { scrollToSaleCard } from "./scroll-to-sale-card";

/** Identifiant de la carte demandée par l'adresse (`#sale-card-<id>`), ou `null`. */
export function saleCardIdFromHash(hash: string): string | null {
  const anchor = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!anchor.startsWith(SALE_CARD_ANCHOR_PREFIX)) return null;
  try {
    return decodeURIComponent(anchor.slice(SALE_CARD_ANCHOR_PREFIX.length)) || null;
  } catch {
    return null;
  }
}

const subscribeNothing = () => () => undefined;

/** Identifiant de la dernière carte de la liste affichée, ou `null`. */
function lastSaleCardId(): string | null {
  const cards = document.querySelectorAll(
    `#${SALES_RESULTS_ID} [id^="${SALE_CARD_ANCHOR_PREFIX}"]`,
  );
  return cards.length ? cards[cards.length - 1].id.slice(SALE_CARD_ANCHOR_PREFIX.length) : null;
}

/**
 * « Retour aux ventes » depuis une fiche arrive sur `/sales?…#sale-card-<id>` : une fois la liste
 * affichée, elle défile jusqu'à la carte de la vente consultée. Une seule fois par arrivée sur la
 * page ; une carte absente de la page (autre page de résultats, filtre changé) ne fait rien.
 *
 * « Page précédente des résultats » d'une fiche arrive sur la fin de la liste (`#sales-pagination`) :
 * la liste défile jusqu'à sa dernière vente, celle qui précède la fiche dans la recherche. L'ancre seule
 * ne suffit pas : une liste lue dans le navigateur arrive après le défilement de Next.js vers elle, et
 * sur mobile un encart sépare la dernière vente de la pagination.
 *
 * La liste visée est celle qui reste affichée : pas celle du rendu serveur, que l'hydratation peut
 * remplacer (`?view=list` : liste dense côté serveur, tableau sur écran large), ni le gabarit de
 * chargement d'une vue chargée à la demande, qui n'a encore aucune vente.
 */
export function useRestoreSaleCard(listReady: boolean) {
  const restored = useRef(false);
  // Faux au rendu serveur et à l'hydratation, vrai au rendu suivant : la largeur d'écran, donc la
  // vue affichée, n'est connue qu'à partir de là.
  const hydrated = useSyncExternalStore(
    subscribeNothing,
    () => true,
    () => false,
  );
  useEffect(() => {
    if (!listReady || !hydrated || restored.current) return;
    const toPagination = window.location.hash === `#${SALES_PAGINATION_ID}`;
    if (!toPagination && !saleCardIdFromHash(window.location.hash)) return;
    const results = document.getElementById(SALES_RESULTS_ID);
    const restore = () => {
      if (results && !results.querySelector(`[id^="${SALE_CARD_ANCHOR_PREFIX}"]`)) return false;
      restored.current = true;
      const saleId = toPagination ? lastSaleCardId() : saleCardIdFromHash(window.location.hash);
      if (saleId) scrollToSaleCard(saleId, { behavior: "instant" });
      return true;
    };
    if (restore() || !results) return;
    const observer = new MutationObserver(() => {
      if (restore()) observer.disconnect();
    });
    observer.observe(results, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [listReady, hydrated]);
}
