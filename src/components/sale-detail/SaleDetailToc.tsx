"use client";

import { useEffect, useEffectEvent, useRef } from "react";
import {
  partLabel,
  partTitleId,
  SALE_DETAIL_PARTS,
  type SaleDetailPart,
} from "@/components/sale-detail/sale-detail-anchors";
import { usePrefersReducedMotion } from "@/hooks/use-media-query";
import type { SaleVenueType } from "@/lib/types";
import styles from "./SaleDetailLayout.module.css";

/**
 * Sommaire de la fiche, collé en haut de l'écran : un lien par partie, la partie lue mise en avant.
 * Après un clic, le titre de la partie prend le focus. `data-sale-tabs` dit à `html` (styles.css) de
 * réserver sa hauteur pour le focus et les ancres.
 */
export function SaleDetailToc({
  active,
  venueType,
}: {
  active: SaleDetailPart;
  venueType: SaleVenueType;
}) {
  const list = useRef<HTMLOListElement>(null);
  const still = usePrefersReducedMotion();
  const left = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const link = list.current?.querySelector<HTMLElement>("[aria-current]");
    if (!link) return;
    // Sur un écran étroit, la partie lue reste visible dans la ligne qui défile.
    list.current?.scrollTo?.({ left: link.offsetLeft - link.offsetWidth / 2 });
    // Le point plein glisse depuis la partie quittée.
    const from = left.current ?? link;
    left.current = link;
    if (still || from === link) return;
    const slide = link.animate?.(
      [{ transform: `translateX(${from.offsetLeft - link.offsetLeft}px)` }, { transform: "none" }],
      {
        pseudoElement: "::before",
        duration: 420,
        easing: getComputedStyle(link).getPropertyValue("--ease-out-soft"),
      },
    );
    return () => slide?.cancel();
  }, [active, still]);
  return (
    <nav aria-label="Sommaire de la fiche" className={styles.toc} data-sale-tabs="">
      <ol ref={list}>
        {SALE_DETAIL_PARTS.map(({ id }) => (
          <li key={id}>
            <a
              href={`#${id}`}
              className="point-tab"
              aria-current={active === id ? "location" : undefined}
              onClick={() => {
                // Le défilement passe par l'ancre (`useSaleDetailAnchors`).
                window.requestAnimationFrame(() =>
                  document.getElementById(partTitleId(id))?.focus({ preventScroll: true }),
                );
              }}
            >
              {partLabel(id, venueType)}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/**
 * Suit la partie lue : la dernière dont le haut a passé le premier quart de l'écran ; avant la
 * première, c'est elle. Sans `IntersectionObserver`, la première partie reste en avant.
 */
export function usePartSpy(onPart: (part: SaleDetailPart) => void) {
  const report = useEffectEvent(onPart);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const parts = SALE_DETAIL_PARTS.flatMap(({ id }) => document.getElementById(id) ?? []);
    if (!parts.length) return;
    // La zone observée est tout ce qui est au-dessus de cette ligne : une partie y entre ou en sort
    // quand son haut la croise, même par un saut d'un bout à l'autre de la page.
    const observer = new IntersectionObserver(
      () => {
        const line = window.innerHeight * 0.25;
        const read = parts.filter((part) => part.getBoundingClientRect().top <= line).at(-1);
        report((read ?? parts[0]).id as SaleDetailPart);
      },
      { rootMargin: "1000000px 0px -75% 0px" },
    );
    for (const part of parts) observer.observe(part);
    return () => observer.disconnect();
  }, []);
}
