"use client";

import { useEffect, useRef } from "react";
import {
  SALE_DETAIL_SECTIONS,
  SALE_DETAIL_STEPS,
  sectionTitleId,
  type SaleDetailSection,
  type SaleDetailStepId,
  stepLabel,
} from "@/components/sale-detail/sale-detail-anchors";
import type { SaleVenueType } from "@/lib/types";
import styles from "./SaleDetailLayout.module.css";

/**
 * Barre des quatre étapes de la fiche, collée sous l'en-tête du site : un lien par étape, l'étape
 * active mise en avant (`aria-current="step"`). Sous 1024 px, elle choisit l'étape affichée ; au-delà,
 * elle suit la lecture. Après un clic, le titre de l'étape prend le focus. `data-sale-tabs` dit à
 * `html` (styles.css) de réserver la hauteur de la barre pour le focus et les ancres.
 */
export function SaleDetailToc({
  active,
  venueType,
}: {
  active: SaleDetailStepId;
  venueType: SaleVenueType;
}) {
  return (
    <nav className={styles.toc} aria-label="Sommaire de la fiche" data-sale-tabs="">
      <ol className={styles.tocList}>
        {SALE_DETAIL_STEPS.map((step) => (
          <li key={step.id}>
            <a
              href={`#${step.id}`}
              className={styles.tocLink}
              aria-current={active === step.id ? "step" : undefined}
              onClick={() => {
                // Le défilement passe par l'ancre (`useSaleDetailAnchors`) ; le focus attend que
                // l'étape soit affichée.
                window.requestAnimationFrame(() =>
                  document
                    .getElementById(sectionTitleId(step.sections[0]))
                    ?.focus({ preventScroll: true }),
                );
              }}
            >
              <span className={styles.tocNumber}>{step.number}</span>{" "}
              <span className={styles.tocLabel}>{stepLabel(step.id, venueType)}</span>
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/**
 * Suit la section lue : celle qui traverse la bande située entre 30 % et 40 % de la hauteur de
 * l'écran. Sans `IntersectionObserver`, la section courante reste celle choisie par les liens.
 */
export function useSectionSpy(onSection: (section: SaleDetailSection) => void) {
  const callback = useRef(onSection);
  useEffect(() => {
    callback.current = onSection;
  });
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) callback.current(entry.target.id as SaleDetailSection);
        }
      },
      { rootMargin: "-30% 0px -60% 0px" },
    );
    for (const section of SALE_DETAIL_SECTIONS) {
      const element = document.getElementById(section.id);
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, []);
}
