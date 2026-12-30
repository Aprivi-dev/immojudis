"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import screenSlider from "@/components/ui/ScreenSlider.module.css";
import { formatPrice } from "@/lib/format";
import type { HomeExample } from "./home-example";
import styles from "./HomePage.module.css";
import scenes from "./HomeScenes.module.css";
import { HOME_SHEETS, HomeSheet, sheetPlayer } from "./HomeSheet";
import { clamp, mix, smooth } from "./scene-motion";
import { useScene } from "./use-scene";

/** La vue de la planche où la balance est à l'équilibre : l'enchère vaut le plafond. */
const LEVEL_VIEW = 7;
/** À l'arrivée sur la balance, l'enchère monte seule de quelques crans, pour montrer le geste. */
const DEMO = { notches: 25, ms: 1_700 };

/** La phrase sous l'enchère : ce qu'elle laisse, ou ce qu'elle coûte. */
export function bidVerdict(
  bid: number,
  totalCost: number,
  {
    ceiling,
    maxTotalCost,
    marketValue,
  }: Pick<HomeExample, "ceiling" | "maxTotalCost" | "marketValue">,
): string {
  if (bid < ceiling)
    return `Vous restez sous votre plafond. Vous pouvez encore monter de ${formatPrice(ceiling - bid)}.`;
  if (bid === ceiling)
    return "C’est votre plafond. Au-delà, chaque enchère entame votre marge de sécurité.";
  if (totalCost < marketValue)
    return `Vous dépassez votre plafond. Votre marge de sécurité perd ${formatPrice(totalCost - maxTotalCost)}.`;
  return `Votre marge de sécurité a disparu. Le bien vous coûte ${formatPrice(totalCost - marketValue)} de plus que sa valeur estimée.`;
}

/**
 * La balance peinte suit l'enchère du visiteur. Les montants sont ceux de l'exemple, calculés sur le
 * serveur à chaque cran (`home-example.ts`).
 */
export function HomeBalance({ example }: { example: HomeExample }) {
  const { startingPrice, ceiling, maxTotalCost, marketValue, safetyMargin, notch, totalCosts } =
    example;
  const lastNotch = totalCosts.length - 1;
  const ceilingNotch = (ceiling - startingPrice) / notch;
  const [position, setPosition] = useState(0);
  const [touched, setTouched] = useState(false);
  const root = useRef<HTMLElement>(null);
  const sheet = useRef<HTMLImageElement>(null);
  const slider = useRef<HTMLInputElement>(null);

  const wake = useScene(root, (section, reducedMotion) => {
    const tilt = sheetPlayer("balance", reducedMotion ? 0 : 111);
    // `undefined` : la démonstration attend que la balance soit à l'écran.
    let demoStart: number | undefined;
    let demoDone = reducedMotion;
    return {
      draw: (now, elapsed) => {
        const input = slider.current;
        if (!input) return false;
        if (input.dataset.touched) demoDone = true;
        if (!demoDone && section.getBoundingClientRect().top < window.innerHeight * 0.45) {
          demoStart ??= now;
          const share = clamp((now - demoStart) / DEMO.ms);
          setPosition(Math.round(DEMO.notches * smooth(share)));
          demoDone = share === 1;
        }
        const at = input.valueAsNumber;
        const target =
          at <= ceilingNotch
            ? (at / ceilingNotch) * LEVEL_VIEW
            : mix(
                LEVEL_VIEW,
                HOME_SHEETS.balance.views - 1,
                (at - ceilingNotch) / (lastNotch - ceilingNotch),
              );
        const tilting = tilt(sheet.current, target, elapsed);
        return tilting || (demoStart !== undefined && !demoDone);
      },
    };
  });

  useEffect(() => wake(), [position, wake]);

  const bid = startingPrice + position * notch;
  const totalCost = totalCosts[position] ?? 0;
  return (
    <section ref={root} className={scenes.balance} aria-labelledby="balance-title">
      <div className={scenes.balanceText}>
        <h2 id="balance-title">Et si vous montiez un peu plus haut&nbsp;?</h2>
        <label className={scenes.bidLabel} htmlFor="home-bid">
          Votre enchère
        </label>
        <output
          className={`${styles.display} ${scenes.bid}`}
          htmlFor="home-bid"
          // Le curseur annonce déjà le montant (`aria-valuetext`).
          aria-live="off"
        >
          {formatPrice(bid)}
        </output>
        <div className={scenes.slider}>
          <input
            ref={slider}
            id="home-bid"
            type="range"
            className={screenSlider.slider}
            min={0}
            max={lastNotch}
            step={1}
            value={position}
            aria-valuetext={formatPrice(bid)}
            data-touched={touched || undefined}
            onChange={(event) => {
              setTouched(true);
              setPosition(event.target.valueAsNumber);
            }}
          />
          <span
            className={scenes.ceilingMark}
            style={{ "--at": ceilingNotch / lastNotch } as CSSProperties}
          >
            Plafond {formatPrice(ceiling)}
          </span>
        </div>
        <p className={scenes.verdict} aria-live={touched ? "polite" : "off"}>
          {bidVerdict(bid, totalCost, example)}
        </p>
        <dl className={scenes.costs}>
          <div>
            <dt>Coût total, frais et travaux compris</dt>
            <dd>{formatPrice(totalCost)}</dd>
          </div>
          <div>
            <dt>Coût total à ne pas dépasser</dt>
            <dd>{formatPrice(maxTotalCost)}</dd>
          </div>
        </dl>
        <p className={styles.note}>
          Suite de l’exemple fictif&nbsp;: bien estimé {formatPrice(marketValue)}, marge de sécurité
          de {formatPrice(safetyMargin)}.
        </p>
      </div>
      <div
        className={scenes.balancePainting}
        role="img"
        aria-label="Peinture : une balance de laiton pèse des pièces d’or et une petite maison ; elle penche selon l’enchère choisie."
      >
        <HomeSheet name="balance" ref={sheet} />
      </div>
    </section>
  );
}
