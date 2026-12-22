"use client";

import { useEffect } from "react";
import { usePrefersReducedMotion } from "@/hooks/use-media-query";

/**
 * Lit la boucle vidéo de la frise du pied de page (`SiteFooterFrieze`, rendue par le layout, hors de
 * l'accueil) : chargée à l'approche de l'écran, lue tant qu'elle y est, déchargée loin de lui. Rien
 * quand le visiteur réduit les animations : l'image fixe suffit.
 *
 * Les téléphones refusent parfois la lecture (économie d'énergie) et la mettent en pause quand
 * l'onglet passe en arrière-plan : le premier geste et le retour sur l'onglet la relancent.
 */
export function HomeFriezeLoop() {
  const reducedMotion = usePrefersReducedMotion();
  useEffect(() => {
    const video = document.querySelector<HTMLVideoElement>("video[data-home-loop]");
    if (reducedMotion || !video || typeof IntersectionObserver === "undefined") return;
    let near = false;
    const play = () => {
      if (!near || document.hidden) return;
      // React ne pose pas toujours l'attribut `muted` : sans lui, la lecture automatique est refusée.
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      if (!video.getAttribute("src") && video.dataset.src) video.src = video.dataset.src;
      if (video.paused) void video.play().catch(() => undefined);
    };
    const onPlaying = () => {
      video.dataset.playing = "";
    };
    const player = new IntersectionObserver(
      ([entry]) => {
        near = entry?.isIntersecting ?? false;
        if (near) play();
        else video.pause();
      },
      { rootMargin: "200px 0px" },
    );
    // Loin de l'écran, la vidéo rend son décodeur : l'image fixe reprend sa place.
    const unloader = new IntersectionObserver(
      ([entry]) => {
        if (!entry || entry.isIntersecting || !video.getAttribute("src")) return;
        delete video.dataset.playing;
        video.removeAttribute("src");
        video.load();
      },
      { rootMargin: "300% 0px" },
    );
    const listeners = new AbortController();
    const { signal } = listeners;
    video.addEventListener("playing", onPlaying, { signal });
    video.addEventListener("canplay", play, { signal });
    for (const type of ["pointerdown", "touchend", "keydown", "pageshow"])
      window.addEventListener(type, play, { passive: true, signal });
    document.addEventListener("visibilitychange", play, { signal });
    player.observe(video);
    unloader.observe(video);
    return () => {
      listeners.abort();
      player.disconnect();
      unloader.disconnect();
      video.pause();
      delete video.dataset.playing;
    };
  }, [reducedMotion]);
  return null;
}
