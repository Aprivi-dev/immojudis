"use client";

import { useRef, type ReactNode } from "react";
import { createHeroScene } from "./hero-scene";
import type { HomeExample } from "./home-example";
import scenes from "./HomeScenes.module.css";
import { useScene } from "./use-scene";

/**
 * Le cadre animé du premier écran : `children` (titre, peinture, quatre temps) vient du serveur, et
 * les points se dessinent par-dessus (`hero-scene.ts`).
 */
export function HomeHeroStage({
  example,
  children,
}: {
  example: HomeExample;
  children: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  useScene(root, (section) => createHeroScene(section, example));
  return (
    <section ref={root} className={scenes.hero} aria-labelledby="home-title">
      <div className={scenes.stage} data-hero="stage">
        {children}
        <canvas className={scenes.dots} aria-hidden />
      </div>
    </section>
  );
}
