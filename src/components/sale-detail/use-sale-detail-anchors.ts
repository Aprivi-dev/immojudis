"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { useSectionSpy } from "@/components/sale-detail/SaleDetailToc";
import { focusUnlockPanel, UNLOCK_PANEL_ID } from "@/components/sale-detail/UnlockCallToAction";
import {
  hiddenStepOf,
  keepPendingAnchor,
  type LegacyDetail,
  legacyDetailForAnchor,
  retargetPendingAnchor,
  revealAnchor,
  type SaleDetailSection,
  type SaleDetailStepId,
  sectionForAnchor,
  stepForAnchor,
  stepForSection,
  stepOf,
} from "@/components/sale-detail/sale-detail-anchors";

/**
 * Clé de `history.state` : la position de défilement que le lecteur quitte quand la fiche le mène à
 * une ancre, retrouvée au retour arrière sur l'adresse sans ancre.
 */
const SCROLL_STATE_KEY = "saleDetailScrollY";

/**
 * Navigation par ancres de la fiche vente : section lue, étape affichée (seule sous 1024 px) et mise
 * en avant dans la barre d'étapes, sections dont une ancre a demandé les blocs lourds, blocs repliés
 * ouverts par une ancre (`#budget`…), et suivi de l'adresse (`#…`) comme des clics sur les liens
 * internes.
 */
export function useSaleDetailAnchors({
  statisticsAvailable,
  budgetTarget,
}: {
  statisticsAvailable: boolean;
  budgetTarget: string;
}) {
  const [activeSection, setActiveSection] = useState<SaleDetailSection>("bien");
  const [activeStep, setActiveStep] = useState<SaleDetailStepId>("bien");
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
  // La prochaine cible atteinte prend le focus (`goToAnchor`).
  const focusOnArrival = useRef(false);
  // La position où revenir, demandée par un retour à l'adresse sans ancre.
  const [arrivalScroll, setArrivalScroll] = useState<{ top: number } | null>(null);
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

  useSectionSpy((section) => {
    setActiveSection(section);
    setActiveStep(stepForSection(section));
  });

  useEffect(() => {
    const syncWithHash = () => {
      const anchor = window.location.hash.slice(1);
      if (!anchor) return;
      const section = sectionForAnchor(anchor, statisticsAvailable);
      if (section) {
        setActiveSection(section);
        forceSection(section);
      }
      // Hors des étapes (`null`), l'étape affichée ne change pas. Hors d'une visite d'ancre non
      // plus : sur bureau, elle suit la lecture, que l'ancre restée dans l'adresse n'écrase pas.
      const step = stepForAnchor(anchor, statisticsAvailable);
      if (step && anchorVisited.current) setActiveStep(step);
      const detail = legacyDetailForAnchor(anchor, budgetTarget);
      if (detail) setDetailOpen(detail, true);
      setAnchorSync((current) => current + 1);
    };
    const visitHash = () => {
      anchorVisited.current = true;
      if (!window.location.hash.slice(1)) {
        // Retour à l'adresse sans ancre (l'entrée d'arrivée) : la fiche revient à sa première
        // étape, puis à la position que le lecteur y avait quittée (`goToAnchor`).
        setActiveSection("bien");
        setActiveStep("bien");
        const top: unknown = window.history.state?.[SCROLL_STATE_KEY];
        if (typeof top === "number") setArrivalScroll({ top });
        return;
      }
      syncWithHash();
    };
    syncWithHash();
    window.addEventListener("hashchange", visitHash);
    return () => window.removeEventListener("hashchange", visitHash);
  }, [budgetTarget, statisticsAvailable]);

  const followAnchor = useEffectEvent(() => {
    const focusTarget = focusOnArrival.current;
    focusOnArrival.current = false;
    const anchor = window.location.hash.slice(1);
    if (!anchor) return;
    if (!anchorVisited.current) return retargetPendingAnchor(budgetTarget, statisticsAvailable);
    anchorVisited.current = false;
    revealAnchor(anchor, budgetTarget, statisticsAvailable, {
      openStep: setActiveStep,
      focusTarget,
    });
  });
  useEffect(() => {
    if (anchorSync) followAnchor();
  }, [anchorSync]);
  // L'étape affichée a changé : l'ancre en attente dont elle masquait la cible y mène maintenant.
  useEffect(() => {
    keepPendingAnchor();
  }, [activeStep]);
  // Retour à l'adresse sans ancre : la première étape est rendue, la position quittée retrouvée.
  useEffect(() => {
    if (arrivalScroll) window.scrollTo(0, arrivalScroll.top);
  }, [arrivalScroll]);

  // Va à une ancre de la fiche : l'adresse la garde (la fiche débloquée, montée à la place de la
  // fiche gratuite, la relit), sa section est montée et son étape affichée. `focusTarget` : le
  // lien suivi est dans une étape que l'arrivée masque (voir `revealAnchor`).
  const goToAnchor = (anchor: string, { focusTarget = false }: { focusTarget?: boolean } = {}) => {
    // La position quittée reste dans l'entrée d'historique, avec l'état qu'y garde Next.
    window.history.replaceState(
      { ...window.history.state, [SCROLL_STATE_KEY]: window.scrollY },
      "",
    );
    window.history.pushState(null, "", `#${anchor}`);
    focusOnArrival.current = focusTarget;
    const section = sectionForAnchor(anchor, statisticsAvailable);
    if (section) {
      setActiveSection(section);
      forceSection(section);
    }
    const step = stepForAnchor(anchor, statisticsAvailable);
    if (step) setActiveStep(step);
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
    if (!link || !anchor) return;
    // La carte de déblocage est au-dessus du sommaire : on y va sans toucher à l'adresse.
    if (anchor === UNLOCK_PANEL_ID) {
      if (focusUnlockPanel()) event.preventDefault();
      return;
    }
    // Ouverture dans un autre onglet ou une autre fenêtre : le navigateur s'en charge.
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    const section = sectionForAnchor(anchor, statisticsAvailable);
    const step = stepForAnchor(anchor, statisticsAvailable);
    if (!section && !step) return;
    const target = document.getElementById(anchor);
    // L'étape de la cible (de sa section, pour un bloc pas encore chargé) n'est pas affichée : le
    // lien la fait afficher à la place de la sienne.
    const destination = target ?? (section ? document.getElementById(section) : null);
    const opensHiddenStep = destination != null && hiddenStepOf(destination) != null;
    if (section) {
      setActiveSection(section);
      // Le lecteur va à cette section : ses blocs lourds se chargent sans attendre le défilement.
      forceSection(section);
    }
    if (step) setActiveStep(step);
    const detail = legacyDetailForAnchor(anchor, budgetTarget);
    if (detail) setDetailOpen(detail, true);
    // La cible est dans la page et visible (ni repliée, ni dans une étape masquée) : le navigateur
    // s'en charge.
    if (target && !opensHiddenStep && !target.closest("details:not([open])")) return;
    event.preventDefault();
    // Un lien d'une étape qui va être masquée perdrait le focus : la cible le prendra.
    goToAnchor(anchor, { focusTarget: opensHiddenStep && stepOf(link) != null });
  };

  return {
    activeSection,
    activeStep,
    forced,
    expandedDetails,
    setDetailOpen,
    goToAnchor,
    handleSectionLink,
  };
}
