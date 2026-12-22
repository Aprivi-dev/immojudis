"use client";

import Link from "next/link";
import { useRef } from "react";
import styles from "./HomePage.module.css";
import scenes from "./HomeScenes.module.css";
import { HOME_SHEETS, HomeSheet, showView } from "./HomeSheet";
import { approach } from "./scene-motion";
import { useScene } from "./use-scene";

/** Les règles d'une vente au tribunal, telles que la FAQ de la page les détaille (mêmes articles). */
const RULES = [
  {
    value: "1 avocat",
    text: "inscrit au barreau du tribunal : lui seul peut porter vos enchères à l’audience.",
  },
  {
    value: "10 %",
    text: "de la mise à prix à lui remettre en garantie avant l’audience, avec un minimum de 3 000 € (art. R. 322-41).",
  },
  {
    value: "10 jours",
    text: "pendant lesquels une surenchère du dixième peut rouvrir la vente (art. R. 322-50 et R. 322-51).",
  },
  {
    value: "2 mois",
    text: "pour payer après l’adjudication définitive, sinon le bien est remis en vente.",
  },
  {
    value: "0 clause",
    text: "de prêt, en principe : le financement se prépare avant l’audience.",
  },
];

/**
 * Les règles du tribunal, face à la salle d'audience : quand la section occupe l'écran, ou quand le
 * visiteur survole les règles, la salle lève les yeux de son téléphone.
 */
export function HomeRules() {
  const root = useRef<HTMLElement>(null);
  const sheet = useRef<HTMLImageElement>(null);
  const rules = useRef<HTMLDListElement>(null);
  const wake = useScene(root, (section, reducedMotion) => {
    let view = 0;
    return {
      draw: (_now, elapsed) => {
        if (reducedMotion || !sheet.current) return false;
        const { top, bottom } = section.getBoundingClientRect();
        const onStage = top < window.innerHeight * 0.25 && bottom > window.innerHeight * 0.6;
        const target =
          onStage || rules.current?.matches(":hover") ? HOME_SHEETS.audience.views - 1 : 0;
        view = approach(view, target, elapsed, 230, 0.02);
        showView(sheet.current, "audience", view);
        return view !== target;
      },
    };
  });
  return (
    <section ref={root} className={scenes.rules} aria-labelledby="rules-title">
      <div
        className={scenes.courtroom}
        role="img"
        aria-label="Peinture : des avocats en robe et des personnages de la Renaissance regardent un téléphone, puis lèvent les yeux."
      >
        <div className={scenes.courtroomFrame}>
          <HomeSheet name="audience" ref={sheet} />
        </div>
      </div>
      <div className={scenes.rulesText}>
        <h2 id="rules-title">Les règles du tribunal ne se négocient pas.</h2>
        <dl ref={rules} className={scenes.rulesList} onPointerEnter={wake} onPointerLeave={wake}>
          {RULES.map(({ value, text }) => (
            <div key={value}>
              <dt>{value}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
        <p className={scenes.rulesLinks}>
          <Link href="/avocats" prefetch={false} className={styles.textLink}>
            Trouver un avocat par barreau
          </Link>
          <Link href="/tribunaux" prefetch={false} className={styles.textLink}>
            Consulter les tribunaux
          </Link>
        </p>
      </div>
    </section>
  );
}
