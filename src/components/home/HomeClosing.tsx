"use client";

import { useRef } from "react";
import { HomeBrowseLink } from "./HomeActions";
import { HomePainting } from "./HomePainting";
import styles from "./HomePage.module.css";
import scenes from "./HomeScenes.module.css";
import { HOME_SHEETS, HomeSheet, showView } from "./HomeSheet";
import { approach, clamp } from "./scene-motion";
import { useScene } from "./use-scene";

const LAST_VIEW = HOME_SHEETS.cle.views - 1;

/** Dernier écran : la main avance la clé pendant que la page défile. Sans script, la clé est tendue. */
export function HomeClosing() {
  const root = useRef<HTMLElement>(null);
  const sheet = useRef<HTMLImageElement>(null);
  useScene(root, (section, reducedMotion) => {
    let view: number = reducedMotion ? LAST_VIEW : 0;
    return {
      draw: (_now, elapsed) => {
        if (!sheet.current) return false;
        const { top, height } = section.getBoundingClientRect();
        const screen = window.innerHeight;
        const target = reducedMotion
          ? LAST_VIEW
          : clamp((screen * 0.25 - top) / (height - screen * 0.85)) * LAST_VIEW;
        view = approach(view, target, elapsed, 111, 0.02);
        showView(sheet.current, "cle", view);
        return view !== target;
      },
    };
  });
  return (
    <section ref={root} className={scenes.closing} aria-labelledby="closing-title">
      <div className={scenes.closingStage}>
        <div
          className={scenes.table}
          role="img"
          aria-label="Peinture : une main repose sur un ordinateur fermé, une autre tend une clé ancienne."
        >
          <HomePainting name="08-cle" alt="" sizes="(max-width: 860px) 270vw, 100vw" />
          <div className={scenes.key}>
            <HomeSheet name="cle" view={LAST_VIEW} ref={sheet} />
          </div>
        </div>
        <div className={scenes.closingText}>
          <h2 id="closing-title">La salle d’audience n’est pas l’endroit où réfléchir.</h2>
          <div className={styles.actions}>
            <HomeBrowseLink className={styles.buttonLight}>Commencer par la carte</HomeBrowseLink>
          </div>
        </div>
      </div>
    </section>
  );
}
