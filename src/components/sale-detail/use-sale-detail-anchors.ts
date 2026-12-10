"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { useSectionSpy } from "@/components/sale-detail/SaleDetailToc";
import { focusUnlockPanel, UNLOCK_PANEL_ID } from "@/components/sale-detail/UnlockCallToAction";
import {
  type LegacyDetail,
  legacyDetailForAnchor,
  retargetPendingAnchor,
  revealAnchor,
  type SaleDetailSection,
  sectionForAnchor,
} from "@/components/sale-detail/sale-detail-anchors";

/**
 * Navigation par ancres de la fiche vente : section mise en avant dans le sommaire, sections dont
 * une ancre a demandé les blocs lourds, blocs repliés ouverts par une ancre (`#budget`…), et suivi
 * de l'adresse (`#…`) comme des clics sur les liens internes.
 */
export function useSaleDetailAnchors({
  statisticsAvailable,
  budgetTarget,
}: {
  statisticsAvailable: boolean;
  budgetTarget: string;
}) {
  const [activeSection, setActiveSection] = useState<SaleDetailSection>("bien");
  // Sections dont une ancre a demandé les blocs lourds : ils sont montés sans attendre le défilement.
  const [forcedSections, setForcedSections] = useState<ReadonlySet<SaleDetailSection>>(
    () => new Set(),
  );
  // Relu après chaque passage sur l'adresse, une fois rendus la section et les blocs qu'il ouvre.
  const [anchorSync, setAnchorSync] = useState(0);
  // Une visite d'ancre (arrivée sur la fiche, `hashchange`, lien interne) mène à l'ancre. Un
  // changement de `budgetTarget` ou de `statisticsAvailable` n'en est pas une : il ne fait que
  // recibler l'ancre encore en attente, sans ramener un lecteur parti lire ailleurs.
  const anchorVisited = useRef(true);
  const [expandedDetails, setExpandedDetails] = useState<Partial<Record<LegacyDetail, boolean>>>(
    {},
  );
  const setDetailOpen = (detail: LegacyDetail, open: boolean) => {
    setExpandedDetails((current) =>
      current[detail] === open ? current : { ...current, [detail]: open },
    );
  };
  const forceSection = (section: SaleDetailSection) => {
    setForcedSections((current) =>
      current.has(section) ? current : new Set(current).add(section),
    );
  };
  const forced = (section: SaleDetailSection) => forcedSections.has(section);

  useSectionSpy(setActiveSection);

  useEffect(() => {
    const syncWithHash = () => {
      const anchor = window.location.hash.slice(1);
      if (!anchor) return;
      const section = sectionForAnchor(anchor, statisticsAvailable);
      if (section) {
        setActiveSection(section);
        forceSection(section);
      }
      const detail = legacyDetailForAnchor(anchor, budgetTarget);
      if (detail) setDetailOpen(detail, true);
      setAnchorSync((current) => current + 1);
    };
    const visitHash = () => {
      anchorVisited.current = true;
      syncWithHash();
    };
    syncWithHash();
    window.addEventListener("hashchange", visitHash);
    return () => window.removeEventListener("hashchange", visitHash);
  }, [budgetTarget, statisticsAvailable]);

  const followAnchor = useEffectEvent(() => {
    const anchor = window.location.hash.slice(1);
    if (!anchor) return;
    if (!anchorVisited.current) return retargetPendingAnchor(budgetTarget, statisticsAvailable);
    anchorVisited.current = false;
    revealAnchor(anchor, budgetTarget, statisticsAvailable);
  });
  useEffect(() => {
    if (anchorSync) followAnchor();
  }, [anchorSync]);

  // Va à une ancre de la fiche : l'adresse la garde (la fiche débloquée, montée à la place de la
  // fiche gratuite, la relit), sa section est montée et mise en avant dans le sommaire.
  const goToAnchor = (anchor: string) => {
    window.history.pushState(null, "", `#${anchor}`);
    const section = sectionForAnchor(anchor, statisticsAvailable);
    if (section) {
      setActiveSection(section);
      forceSection(section);
    }
    const detail = legacyDetailForAnchor(anchor, budgetTarget);
    if (detail) setDetailOpen(detail, true);
    anchorVisited.current = true;
    setAnchorSync((current) => current + 1);
  };

  const handleSectionLink = (event: ReactMouseEvent<HTMLElement>) => {
    const origin = event.target;
    if (!(origin instanceof Element)) return;
    const link = origin.closest<HTMLAnchorElement>('a[href^="#"]');
    const anchor = link?.getAttribute("href")?.slice(1);
    if (!anchor) return;
    // La carte de déblocage est au-dessus du sommaire : on y va sans toucher à l'adresse.
    if (anchor === UNLOCK_PANEL_ID) {
      if (focusUnlockPanel()) event.preventDefault();
      return;
    }
    const section = sectionForAnchor(anchor, statisticsAvailable);
    if (!section) return;
    setActiveSection(section);
    // Le lecteur va à cette section : ses blocs lourds se chargent sans attendre le défilement.
    forceSection(section);
    const detail = legacyDetailForAnchor(anchor, budgetTarget);
    if (detail) setDetailOpen(detail, true);
    const target = document.getElementById(anchor);
    // La cible est dans la page et visible : le navigateur s'en charge.
    if (target && !target.closest("details:not([open])")) return;
    event.preventDefault();
    goToAnchor(anchor);
  };

  return {
    activeSection,
    forced,
    expandedDetails,
    setDetailOpen,
    goToAnchor,
    handleSectionLink,
  };
}
