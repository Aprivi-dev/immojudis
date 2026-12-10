"use client";

import { useEffect } from "react";
import { usePrefersReducedMotion } from "@/hooks/use-media-query";

/**
 * Distance de défilement (px) pendant laquelle la scène épinglée du dernier écran reste à l'écran :
 * plus courte sur écran étroit, où 1 500 px demandent une dizaine de gestes du pouce.
 */
const CLOSING_SCROLL = { wide: 1_500, narrow: 900 } as const;

const clamp = (value: number) => Math.min(1, Math.max(0, value));
/** Avancement de `value` entre `from` et `to`, borné à 0-1. */
const span = (value: number, from: number, to: number) => clamp((value - from) / (to - from));
const mix = (from: number, to: number, t: number) => from + (to - from) * t;

function pageTop(element: HTMLElement): number {
  let top = 0;
  for (let node: HTMLElement | null = element; node; node = node.offsetParent as HTMLElement | null)
    top += node.offsetTop;
  return top;
}

/**
 * Le mouvement des sections peintes de l'accueil, mesuré sur le site de référence (24/11/2026) :
 * - la peinture du dernier écran entre à 40 % et grandit jusqu'à remplir l'écran ;
 * - les blocs `data-home-fx` montent ou se posent à leur entrée dans l'écran ;
 * - les boucles vidéo des peintures ne sont chargées et lues qu'à l'approche de l'écran.
 * Une lecture du défilement par image. Tout est posé par `html[data-home-scenes]` : sans ce script,
 * ou quand le visiteur réduit les animations, la page reste fixe et entièrement lisible.
 */
export function HomeScrollScenes() {
  const reducedMotion = usePrefersReducedMotion();
  useEffect(() => {
    if (reducedMotion) return;
    const root = document.documentElement;
    const all = <T extends HTMLElement = HTMLElement>(selector: string) => [
      ...document.querySelectorAll<T>(selector),
    ];
    const closing = document.querySelector<HTMLElement>('[data-home-scene="closing"]');
    const heroCopy = document.querySelector<HTMLElement>('[data-home-scene="hero-copy"]');
    const grow = document.querySelector<HTMLElement>("[data-home-grow]");
    const growOne = document.querySelector<HTMLElement>("[data-home-grow-one]");
    const growTwo = document.querySelector<HTMLElement>("[data-home-grow-two]");
    const effects = all("[data-home-fx]").map((element) => ({
      element,
      kind: element.dataset.homeFx,
      top: 0,
    }));

    const closingScroll = CLOSING_SCROLL[window.innerWidth >= 960 ? "wide" : "narrow"];
    root.dataset.homeScenes = "";
    root.style.setProperty("--home-closing-scroll", `${closingScroll}px`);

    let viewport = 0;
    let closingTop = 0;
    const measure = () => {
      viewport = window.innerHeight;
      closingTop = closing ? pageTop(closing) : 0;
      // Position mesurée sans le décalage d'entrée en cours.
      for (const effect of effects) {
        effect.element.style.transform = "";
        effect.top = pageTop(effect.element);
      }
    };

    const draw = () => {
      const y = window.scrollY;
      if (heroCopy && y < viewport * 1.2)
        heroCopy.style.transform = `translateY(${(y * 0.12).toFixed(1)}px)`;

      if (closing && grow && growOne && growTwo && y > closingTop - viewport * 1.2) {
        const entering = span(y, closingTop - viewport, closingTop);
        const pinned = span(y, closingTop, closingTop + closingScroll);
        const out = span(pinned, 0.35, 0.6);
        const action = span(pinned, 0.5, 0.78);
        grow.style.transform = `translateY(${(48 * (1 - entering)).toFixed(1)}px) scale(${mix(0.4, 1, span(pinned, 0, 0.5)).toFixed(4)})`;
        growOne.style.transform = `scale(${mix(1, 0.8, out).toFixed(3)})`;
        growOne.style.opacity = String(1 - out);
        growTwo.style.transform = `scale(${mix(0.8, 1, action).toFixed(3)})`;
        growTwo.style.opacity = String(action);
        growTwo.style.pointerEvents = action > 0.5 ? "auto" : "none";
      }

      for (const { element, kind, top } of effects) {
        const t = span(y + viewport, top, top + viewport * 0.42);
        if (kind === "rise") {
          const line = element.firstElementChild as HTMLElement | null;
          const up = span(y + viewport, top + 20, top + viewport * 0.34);
          if (line) line.style.transform = `translateY(${(108 * (1 - up)).toFixed(1)}%)`;
        } else if (kind === "pop") {
          element.style.transform = `scale(${mix(0.9, 1, t).toFixed(3)})`;
          element.style.opacity = String(t);
        }
      }
    };

    let frame = 0;
    const onScroll = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        draw();
      });
    };
    // Après l'arrêt du script (page quittée, animations réduites), plus rien ne doit être redessiné :
    // la promesse des polices peut se résoudre après coup.
    let stopped = false;
    const onResize = () => {
      if (stopped) return;
      measure();
      draw();
    };
    measure();
    draw();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    window.addEventListener("load", onResize);
    void document.fonts?.ready.then(onResize);

    // Boucles vidéo : chargées à l'approche de l'écran, lues tant qu'elles y sont, déchargées loin
    // de l'écran. Les téléphones refusent parfois la lecture (économie d'énergie), la mettent en
    // pause quand l'onglet passe en arrière-plan et limitent le nombre de vidéos décodées à la
    // fois : chaque cas a sa reprise ci-dessous.
    const loops = all<HTMLVideoElement>("video[data-home-loop]");
    const near = new Set<HTMLVideoElement>();
    const start = (video: HTMLVideoElement) => {
      if (!near.has(video) || document.hidden) return;
      // React ne pose pas toujours l'attribut `muted` : sans lui, la lecture automatique est refusée.
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      if (!video.getAttribute("src") && video.dataset.src) video.src = video.dataset.src;
      if (video.paused) void video.play().catch(() => undefined);
    };
    const startNear = () => near.forEach(start);
    const onPlaying = (event: Event) => {
      (event.currentTarget as HTMLVideoElement).dataset.playing = "";
    };
    const onReady = (event: Event) => start(event.currentTarget as HTMLVideoElement);
    const onVisibility = () => {
      if (!document.hidden) startNear();
    };
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                const video = entry.target as HTMLVideoElement;
                if (entry.isIntersecting) {
                  near.add(video);
                  start(video);
                } else {
                  near.delete(video);
                  video.pause();
                }
              }
            },
            { rootMargin: "200px 0px" },
          );
    // Loin de l'écran, la vidéo rend son décodeur : l'image fixe reprend sa place.
    const unloader =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                const video = entry.target as HTMLVideoElement;
                if (entry.isIntersecting || !video.getAttribute("src")) continue;
                delete video.dataset.playing;
                video.removeAttribute("src");
                video.load();
              }
            },
            { rootMargin: "300% 0px" },
          );
    for (const video of loops) {
      video.addEventListener("playing", onPlaying);
      video.addEventListener("canplay", onReady);
      observer?.observe(video);
      unloader?.observe(video);
    }
    // Lecture refusée sans geste (économie d'énergie) : le premier toucher la relance.
    const gestures = ["pointerdown", "touchend", "keydown"] as const;
    for (const type of gestures) window.addEventListener(type, startNear, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", startNear);

    return () => {
      stopped = true;
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("load", onResize);
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      unloader?.disconnect();
      for (const type of gestures) window.removeEventListener(type, startNear);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", startNear);
      near.clear();
      for (const video of loops) {
        video.removeEventListener("playing", onPlaying);
        video.removeEventListener("canplay", onReady);
        video.pause();
        delete video.dataset.playing;
      }
      delete root.dataset.homeScenes;
      root.style.removeProperty("--home-closing-scroll");
      // Seuls les styles posés ici sont retirés.
      const reset = (element: HTMLElement | null) => {
        if (!element) return;
        element.style.transform = "";
        element.style.opacity = "";
        element.style.pointerEvents = "";
      };
      [heroCopy, grow, growOne, growTwo].forEach(reset);
      for (const { element } of effects) {
        reset(element);
        reset(element.firstElementChild as HTMLElement | null);
      }
    };
  }, [reducedMotion]);
  return null;
}
