"use client";

import { useRef } from "react";
import { formatPrice } from "@/lib/format";
import type { HomeExample } from "./home-example";
import { HomePainting } from "./HomePainting";
import scenes from "./HomeScenes.module.css";
import { approach, clamp, smooth } from "./scene-motion";
import { useScene, type Scene } from "./use-scene";

const PANELS = [
  {
    title: "Ce que dit le dossier",
    text: "Occupation, travaux, charges, servitudes : ce que les pièces révèlent quand elles sont publiées.",
  },
  {
    title: "Ce que valent les voisins",
    text: "Une valeur estimée à partir des ventes déjà enregistrées autour du bien, avec sa fourchette.",
  },
  {
    title: "Quand une vente arrive",
    text: "Une alerte vous signale par email les ventes que nous collectons dans votre secteur.",
  },
];

/**
 * Les portes suivent le défilement : la page s'arrête pendant qu'elles s'ouvrent (écran large), ou
 * elles s'ouvrent en montant vers le milieu de l'écran (écran étroit). `--open` (0 fermé, 1 ouvert)
 * et `--captions` sont lus par la feuille de style, qui les tient ouvertes sans script.
 */
function createRetableScene(root: HTMLElement, reducedMotion: boolean): Scene {
  const stage = root.querySelector<HTMLElement>("[data-retable-stage]");
  const panels = root.querySelector<HTMLElement>("[data-retable]");
  const show = (open: number, captions: number) => {
    root.style.setProperty("--open", open.toFixed(4));
    root.style.setProperty("--captions", captions.toFixed(3));
  };
  if (!stage || !panels || reducedMotion) {
    show(1, 1);
    return { draw: () => false };
  }
  let pinned = false;
  let open = 0;
  return {
    measure: () => {
      pinned = getComputedStyle(stage).position === "sticky";
    },
    draw: (_now, elapsed) => {
      const rect = root.getBoundingClientRect();
      const middle = panels.getBoundingClientRect().top + panels.offsetHeight / 2;
      const view = window.innerHeight;
      const target = pinned
        ? clamp((-rect.top / (rect.height - stage.offsetHeight) - 0.05) / 0.72)
        : clamp((view * 0.76 - middle) / (view * 0.42));
      open = approach(open, target, elapsed, 84);
      const eased = smooth(open);
      show(eased, pinned ? clamp((eased - 0.41) / 0.47) : 1);
      return open !== target;
    },
  };
}

/**
 * Le retable : l'annonce, écrite en points sur deux portes fermées, s'ouvre sur les trois peintures
 * de ce qu'elle ne dit pas.
 */
export function HomeRetable({
  city,
  surfaceM2,
  startingPrice,
}: Pick<HomeExample, "city" | "surfaceM2" | "startingPrice">) {
  const root = useRef<HTMLElement>(null);
  useScene(root, createRetableScene);
  return (
    <section ref={root} className={scenes.retable} aria-labelledby="retable-title">
      <div className={scenes.retableStage} data-retable-stage="">
        <h2 id="retable-title">Derrière l’annonce, tout un tableau.</h2>
        <div className={scenes.panels} data-retable="">
          <div className={scenes.centrePanel}>
            <HomePainting
              name="retable-quartier"
              alt="Peinture : une main tient un compas au-dessus du plan ancien d’une ville, où est plantée une épingle de carte."
              sizes="(max-width: 860px) 64vw, 43vw"
            />
          </div>
          <div className={`${scenes.door} ${scenes.leftDoor}`}>
            <div className={scenes.doorFront}>
              <p>
                Appartement
                <br />
                {surfaceM2}&nbsp;m²
                <br />
                {city}
              </p>
            </div>
            <div className={scenes.doorBack}>
              <HomePainting
                name="retable-pieces"
                alt="Peinture : une loupe et une tablette posées sur une liasse de parchemins scellés."
                sizes="(max-width: 860px) 32vw, 22vw"
              />
            </div>
          </div>
          <div className={`${scenes.door} ${scenes.rightDoor}`}>
            <div className={scenes.doorFront}>
              <p>
                Mise à prix
                <br />
                {formatPrice(startingPrice)}
              </p>
            </div>
            <div className={scenes.doorBack}>
              <HomePainting
                name="retable-alertes"
                alt="Peinture : une main agite une cloche, l’autre tient un téléphone."
                sizes="(max-width: 860px) 32vw, 22vw"
              />
            </div>
          </div>
        </div>
        <div className={scenes.captions}>
          {PANELS.map(({ title, text }) => (
            <div key={title}>
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
