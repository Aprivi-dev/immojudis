"use client";

import { useEffect, useId, useRef, useState } from "react";
import { trackProductEvent } from "@/lib/product-events";
import {
  HOME_DEMO_DISCLAIMER,
  HOME_DEMO_FICTION_LABEL,
  homeDemoScenarioIndex,
  type HomeDemoData,
} from "./home-demo";
import styles from "./HomePage.module.css";

/**
 * Les trois curseurs de la démonstration et le calcul qu'ils choisissent parmi ceux du serveur
 * (`HomeDemo`). Le rendu serveur montre le réglage de départ ; les curseurs restent inactifs tant que
 * le script n'est pas chargé (sans lui, ils ne changeraient rien). La première interaction est
 * mesurée une fois (`home_example_used`).
 */
export function HomeDemoControls({ data }: { data: HomeDemoData }) {
  const { texts, settings, scenarios } = data;
  const [positions, setPositions] = useState(() => settings.map((setting) => setting.initial));
  const [ready, setReady] = useState(false);
  const used = useRef(false);
  const id = useId();
  useEffect(() => setReady(true), []);

  const current = scenarios[homeDemoScenarioIndex(settings, positions)];
  // Les calculs viennent du serveur avec les curseurs : un rang sans calcul est une erreur, pas un
  // autre réglage affiché à la place.
  if (!current) throw new Error("Démonstration de l'accueil : réglage sans calcul.");
  const result = current.lines.find(([kind]) => kind === "result");
  const steps = current.lines.filter(([kind]) => kind !== "result");

  const move = (rank: number, value: number) => {
    if (!used.current) {
      used.current = true;
      trackProductEvent("home_example_used");
    }
    setPositions((previous) =>
      previous.map((position, index) => (index === rank ? value : position)),
    );
  };

  return (
    <div className={styles.demo}>
      <div className={styles.demoAside}>
        <fieldset className={styles.demoControls} disabled={!ready}>
          <legend className={styles.demoLegend}>Vos hypothèses sur l’exemple</legend>
          <noscript>
            <p className={styles.demoNoScript}>
              Les curseurs demandent JavaScript : sans lui, la page montre le calcul de départ de
              l’exemple.
            </p>
          </noscript>
          {settings.map((setting, rank) => {
            const inputId = `${id}-${setting.id}`;
            const position = positions[rank] ?? setting.initial;
            const valueText = texts[setting.options[position] ?? 0];
            return (
              <div key={setting.id} className={styles.demoControl}>
                <div className={styles.demoControlHead}>
                  <label htmlFor={inputId}>{texts[setting.label]}</label>
                  <span className={styles.demoValue} aria-hidden>
                    {valueText}
                  </span>
                </div>
                <input
                  id={inputId}
                  type="range"
                  min={0}
                  max={setting.options.length - 1}
                  step={1}
                  value={position}
                  aria-valuetext={valueText}
                  onChange={(event) => move(rank, Number(event.currentTarget.value))}
                />
                <div className={styles.demoScale} aria-hidden>
                  <span>{texts[setting.options[0] ?? 0]}</span>
                  <span>{texts[setting.options[setting.options.length - 1] ?? 0]}</span>
                </div>
              </div>
            );
          })}
        </fieldset>
        {/* Écran étroit : le plafond reste en vue sous les curseurs ; la carte, plus bas, l'annonce. */}
        {result ? (
          <p className={styles.demoPeek} aria-hidden>
            {texts[result[1]]} de l’exemple <strong>{texts[current.limit]}</strong>
          </p>
        ) : null}
      </div>

      <article className={styles.demoCard} aria-labelledby={`${id}-limit`}>
        <p className={styles.demoBadge}>{HOME_DEMO_FICTION_LABEL}</p>
        {result ? (
          <div className={styles.demoLimit}>
            <h3 id={`${id}-limit`}>
              {texts[result[1]]} de l’exemple{" "}
              <strong className={styles.demoLimitValue}>{texts[current.limit]}</strong>
            </h3>
            <p className={styles.demoDetail}>{texts[result[3]]}</p>
          </div>
        ) : null}
        <p role="status" className={styles.demoSummary}>
          {texts[current.summary]}
        </p>
        <ol className={styles.demoLines} aria-label="Le calcul, ligne par ligne">
          {steps.map(([kind, label, amount, detail]) => (
            <li key={label} data-kind={kind}>
              <span className={styles.demoLineLabel}>{texts[label]}</span>
              <span className={styles.demoLineAmount}>{texts[amount]}</span>
              <span className={styles.demoDetail}>{texts[detail]}</span>
            </li>
          ))}
        </ol>
        <p className={styles.demoDisclaimer}>{HOME_DEMO_DISCLAIMER}</p>
      </article>
    </div>
  );
}
