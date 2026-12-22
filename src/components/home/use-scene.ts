"use client";

import { useCallback, useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { usePrefersReducedMotion } from "@/hooks/use-media-query";

export type Scene = {
  /**
   * Relève la mise en page : au départ, à chaque changement de taille de la scène, puis à l'arrivée des
   * polices (`fontsReady`), qui change la largeur des titres.
   */
  measure?: (fontsReady: boolean) => void;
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
 * Anime une scène de l'accueil tant qu'elle est près de l'écran : une image par changement de
 * défilement, puis autant que `draw` en demande. `create` reçoit l'élément de la scène ; il est
 * rappelé quand le visiteur change son réglage « réduire les animations ». Rend de quoi demander une
 * image depuis un geste (curseur, survol).
 *
 * La taille suivie est celle de la scène, pas de la fenêtre : la feuille de style la calcule en `svh`
 * et `lvh`, que la barre d'adresse d'un téléphone ne change pas en se repliant.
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
    if (!element || typeof IntersectionObserver === "undefined") return;
    const scene = createScene(element, reducedMotion);
    let frame = 0;
    let last = 0;
    let near = false;
    let fontsReady = false;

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
    const measure = () => {
      scene.measure?.(fontsReady);
      request();
    };
    const visibility = new IntersectionObserver(
      ([entry]) => {
        near = entry?.isIntersecting ?? false;
        request();
      },
      { rootMargin: "25% 0px" },
    );
    // Rend aussi la taille de départ, avant la première image.
    const size = new ResizeObserver(measure);

    wake.current = request;
    visibility.observe(element);
    size.observe(element);
    window.addEventListener("scroll", request, { passive: true });
    let stopped = false;
    void document.fonts.ready.then(() => {
      fontsReady = true;
      if (!stopped) measure();
    });
    return () => {
      stopped = true;
      wake.current = () => undefined;
      cancelAnimationFrame(frame);
      visibility.disconnect();
      size.disconnect();
      window.removeEventListener("scroll", request);
      scene.dispose?.();
    };
  }, [root, reducedMotion]);

  return useCallback(() => wake.current(), []);
}
