"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { usePartSpy } from "@/components/sale-detail/SaleDetailToc";
import { focusUnlockPanel, UNLOCK_PANEL_ID } from "@/components/sale-detail/UnlockCallToAction";
import {
  readerLeftServedAnchor,
  retargetPendingAnchor,
  revealAnchor,
  type SaleDetailPart,
  type SaleDetailSection,
  sectionForAnchor,
} from "@/components/sale-detail/sale-detail-anchors";
import { useHasHydrated } from "@/hooks/use-has-hydrated";

/**
 * Navigation par ancres de la fiche vente : partie lue (sommaire), blocs lourds qu'une ancre fait
 * charger sans attendre le défilement, et suivi de l'adresse (`#…`) comme des clics sur les liens
 * internes, qui ouvrent le bloc replié où est leur cible.
 */
export function useSaleDetailAnchors({
  statisticsAvailable,
  budgetTarget,
}: {
  statisticsAvailable: boolean;
  budgetTarget: string;
}) {
  const [activePart, setActivePart] = useState<SaleDetailPart>("points-a-verifier");
  // Blocs dont une ancre a demandé le contenu : il est monté sans attendre le défilement.
  const [forcedSections, setForcedSections] = useState<ReadonlySet<SaleDetailSection>>(
    () => new Set(),
  );
  // Relu après chaque passage sur l'adresse, une fois rendus les blocs qu'il fait charger.
  const [anchorSync, setAnchorSync] = useState(0);
  // Une visite d'ancre (arrivée sur la fiche, `hashchange`, lien interne) mène à l'ancre. Un
  // changement de `budgetTarget` ou de `statisticsAvailable` n'en est pas une : il ne fait que
  // recibler l'ancre encore en attente, sans ramener un lecteur parti lire ailleurs.
  // `served` : l'arrivée sur une page servie, que le lecteur a pu parcourir avant que la fiche réponde.
  const hydrated = useHasHydrated();
  const anchorVisit = useRef<"served" | "requested" | null>(hydrated ? "requested" : "served");
  const forceAnchor = (anchor: string) => {
    const section = sectionForAnchor(anchor, statisticsAvailable);
    if (!section) return;
    setForcedSections((current) =>
      current.has(section) ? current : new Set(current).add(section),
    );
  };
  const forced = (section: SaleDetailSection) => forcedSections.has(section);

  usePartSpy(setActivePart);

  const syncWithHash = useEffectEvent(() => {
    const anchor = window.location.hash.slice(1);
    if (!anchor) return;
    // Mesuré avant que les blocs montés ci-dessous ne déplacent la page sous un lecteur resté en place.
    if (anchorVisit.current === "served") {
      const left = readerLeftServedAnchor(anchor, budgetTarget, statisticsAvailable);
      anchorVisit.current = left ? null : "requested";
    }
    forceAnchor(anchor);
    setAnchorSync((current) => current + 1);
  });
  useEffect(() => {
    syncWithHash();
  }, [budgetTarget, statisticsAvailable]);
  useEffect(() => {
    const visitHash = () => {
      anchorVisit.current = "requested";
      syncWithHash();
    };
    window.addEventListener("hashchange", visitHash);
    return () => window.removeEventListener("hashchange", visitHash);
  }, []);

  const followAnchor = useEffectEvent(() => {
    const anchor = window.location.hash.slice(1);
    if (!anchor) return;
    if (!anchorVisit.current) return retargetPendingAnchor(budgetTarget, statisticsAvailable);
    anchorVisit.current = null;
    revealAnchor(anchor, budgetTarget, statisticsAvailable);
  });
  useEffect(() => {
    if (anchorSync) followAnchor();
  }, [anchorSync]);

  // Va à une ancre de la fiche : l'adresse la garde (la fiche débloquée, montée à la place de la
  // fiche gratuite, la relit) et son bloc est monté.
  const goToAnchor = (anchor: string) => {
    window.history.pushState(null, "", `#${anchor}`);
    forceAnchor(anchor);
    anchorVisit.current = "requested";
    setAnchorSync((current) => current + 1);
  };

  const handleSectionLink = (event: ReactMouseEvent<HTMLElement>) => {
    const origin = event.target;
    if (!(origin instanceof Element)) return;
    const link = origin.closest<HTMLAnchorElement>('a[href^="#"]');
    const anchor = link?.getAttribute("href")?.slice(1);
    if (!link || !anchor) return;
    // La carte de déblocage n'est pas dans une partie : on y va sans toucher à l'adresse.
    if (anchor === UNLOCK_PANEL_ID) {
      if (focusUnlockPanel()) event.preventDefault();
      return;
    }
    // Ouverture dans un autre onglet ou une autre fenêtre : le navigateur s'en charge.
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    if (!sectionForAnchor(anchor, statisticsAvailable)) return;
    // Le lecteur va à ce bloc : son contenu se charge sans attendre le défilement.
    forceAnchor(anchor);
    // La cible est dans la page et visible : le navigateur s'en charge.
    const target = document.getElementById(anchor);
    if (target && !target.closest("details:not([open])")) return;
    event.preventDefault();
    goToAnchor(anchor);
  };

  return { activePart, forced, goToAnchor, handleSectionLink };
}
