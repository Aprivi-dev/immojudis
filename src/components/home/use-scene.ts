"use client";

import { useCallback, useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { usePrefersReducedMotion } from "@/hooks/use-media-query";

export type Scene = {
  /** Relève la mise en page : au départ, puis à chaque changement de taille. */
  measure?: () => void;
  /**
   * Dessine une image. `elapsed` : temps (ms) depuis l'image précédente. Rend `true` tant que le
   * mouvement continue sans que la page défile.
   */
  draw: (now: number, elapsed: number) => boolean;
  /** Retire ce que la scène a branché sur la page. */
  dispose?: () => void;
};

/** Une image attendue plus longtemps ne fait pas sauter le mouvement (onglet revenu au premier plan). */
const LONGEST_FRAME_MS = 64;
/**
 * La barre d'adresse d'un téléphone change la hauteur de la fenêtre à chaque défilement : sous ce
 * seuil (px), ce n'est pas un changement de taille.
 */
const ADDRESS_BAR_PX = 140;

/**
 * Anime une scène de l'accueil tant qu'elle est près de l'écran : une image par changement de
 * défilement, puis autant que `draw` en demande. `create` reçoit l'élément de la scène ; il est
 * rappelé quand le visiteur change son réglage « réduire les animations ». Rend de quoi demander une
 * image depuis un geste (curseur, survol).
 */
export function useScene(
  root: RefObject<HTMLElement | null>,
  create: (root: HTMLElement, reducedMotion: boolean) => Scene,
): () => void {
  const reducedMotion = usePrefersReducedMotion();
  const wake = useRef<() => void>(() => undefined);
  const createScene = useEffectEvent(create);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const scene = createScene(element, reducedMotion);
    let frame = 0;
    let last = 0;
    let near = typeof IntersectionObserver === "undefined";
    let width = window.innerWidth;
    let height = window.innerHeight;

    const tick = (now: number) => {
      frame = 0;
      const elapsed = last ? Math.min(now - last, LONGEST_FRAME_MS) : 16;
      const moving = scene.draw(now, elapsed);
      last = moving ? now : 0;
      if (moving) request();
    };
    const request = () => {
      if (near) frame ||= requestAnimationFrame(tick);
    };
    const remeasure = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      scene.measure?.();
      request();
    };
    const onResize = () => {
      const sameSize =
        window.innerWidth === width && Math.abs(window.innerHeight - height) <= ADDRESS_BAR_PX;
      if (!sameSize) remeasure();
    };
    const observer = near
      ? null
      : new IntersectionObserver(
          ([entry]) => {
            near = entry?.isIntersecting ?? false;
            request();
          },
          { rootMargin: "25% 0px" },
        );

    wake.current = request;
    remeasure();
    observer?.observe(element);
    window.addEventListener("scroll", request, { passive: true });
    window.addEventListener("resize", onResize);
    // Les titres changent de largeur quand leur police arrive.
    let stopped = false;
    void document.fonts?.ready.then(() => {
      if (!stopped) remeasure();
    });
    return () => {
      stopped = true;
      wake.current = () => undefined;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("scroll", request);
      window.removeEventListener("resize", onResize);
      scene.dispose?.();
    };
  }, [root, reducedMotion]);

  return useCallback(() => wake.current(), []);
}
