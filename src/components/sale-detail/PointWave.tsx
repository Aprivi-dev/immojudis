"use client";

import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { usePrefersReducedMotion } from "@/hooks/use-media-query";
import styles from "./PointWave.module.css";

/** Un point de 7 px dans une case de 10 : la trame du site (`--point-rows`). */
const PITCH = 10;
const POINT = 7;
/** La vague couvre le bloc, puis le découvre, en autant de temps. */
const HALF_MS = 500;

const ease = (t: number) => t * t * (3 - 2 * t);
const clamp = (t: number) => Math.min(1, Math.max(0, t));

/**
 * La taille d'un point, de 0 à une case entière. `delay` : son tour dans la vague, de 0 à 1. À la fin de
 * la première moitié, les points se touchent : ce qui change dessous ne se voit pas.
 */
function pointSize(half: number, delay: number): number {
  const grown = ease(clamp((half - delay * 0.65) / 0.35));
  const joined = ease(clamp((half - 0.78) / 0.22));
  return grown * (POINT + (PITCH - POINT) * joined);
}

/** Joue la vague une fois, puis appelle `onEnd` ; rend de quoi l'arrêter. */
function playWave(
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  onEnd: () => void,
): () => void {
  const { width, height } = canvas.getBoundingClientRect();
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.scale(scale, scale);
  context.fillStyle = getComputedStyle(canvas).color;
  const points: Array<{ x: number; y: number; delay: number }> = [];
  for (let y = 0; y < height; y += PITCH) {
    for (let x = 0; x < width; x += PITCH) {
      points.push({ x, y, delay: 0.55 * (x / width) + 0.45 * Math.random() });
    }
  }

  let started: number | null = null;
  const draw = (now: number) => {
    started ??= now;
    const elapsed = now - started;
    const covering = elapsed < HALF_MS;
    canvas.dataset.wave = covering ? "covering" : "uncovering";
    context.clearRect(0, 0, width, height);
    for (const { x, y, delay } of points) {
      const size = covering
        ? pointSize(elapsed / HALF_MS, delay)
        : pointSize(2 - elapsed / HALF_MS, 1 - delay);
      if (size > 0) context.fillRect(x, y, size, size);
    }
    if (elapsed < 2 * HALF_MS) frame = requestAnimationFrame(draw);
    else onEnd();
  };
  let frame = requestAnimationFrame(draw);
  return () => cancelAnimationFrame(frame);
}

/**
 * Une vague de points terracotta qui découvre le bloc où elle est posée, une fois, quand il arrive à
 * l'écran ; `onEnd` la retire. Décor seul : sans elle (animations réduites, pas de canvas), le bloc est
 * là tout de suite.
 */
export function PointWave({ onEnd }: { onEnd: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const still = usePrefersReducedMotion();
  const reportEnd = useEffectEvent(onEnd);
  useLayoutEffect(() => {
    const canvas = ref.current;
    const context = still ? null : canvas?.getContext("2d");
    if (!canvas || !context) return;
    // Sur téléphone, la page peut être ailleurs : la vague attend que le bloc soit à l'écran.
    canvas.dataset.wave = "covering";
    let stop = () => {};
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        stop = playWave(canvas, context, () => reportEnd());
      },
      { threshold: 0.5 },
    );
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      stop();
      delete canvas.dataset.wave;
    };
  }, [still]);
  return (
    <div aria-hidden="true" className={styles.wave}>
      <canvas ref={ref} />
    </div>
  );
}
