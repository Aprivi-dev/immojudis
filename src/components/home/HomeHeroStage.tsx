"use client";

import { useRef, type ReactNode } from "react";
import type { HeroAmounts } from "./hero-figures";
import { createHeroScene } from "./hero-scene";
import scenes from "./HomeScenes.module.css";
import { useScene } from "./use-scene";

/**
 * Le cadre animé du premier écran : `children` (titre, peinture, quatre temps) vient du serveur, et
 * les points se dessinent par-dessus (`hero-scene.ts`).
 */
export function HomeHeroStage({
  amounts,
  notch,
  children,
}: {
  amounts: HeroAmounts;
  /** Ce que vaut un point, en euros. */
  notch: number;
  children: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  useScene(root, (section) => createHeroScene(section, amounts, notch));
  return (
    <section ref={root} className={scenes.hero} aria-labelledby="home-title">
      <div className={scenes.stage} data-hero="stage">
        {children}
        <canvas className={scenes.dots} aria-hidden />
      </div>
    </section>
  );
}
