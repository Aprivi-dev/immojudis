import { useEffect, useRef } from "react";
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
 */
export function useRestoreSaleCard(listReady: boolean) {
  const restored = useRef(false);
  useEffect(() => {
    if (!listReady || restored.current) return;
    const saleId =
      window.location.hash === `#${SALES_PAGINATION_ID}`
        ? lastSaleCardId()
        : saleCardIdFromHash(window.location.hash);
    if (!saleId) return;
    restored.current = true;
    scrollToSaleCard(saleId, { behavior: "instant" });
  }, [listReady]);
}
