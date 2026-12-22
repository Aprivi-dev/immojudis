"use client";

import Link from "next/link";
import { useRef } from "react";
import { HomePainting } from "./HomePainting";
import styles from "./HomePage.module.css";
import scenes from "./HomeScenes.module.css";
import { useScene } from "./use-scene";

const SALE_KINDS = [
  {
    title: "Au tribunal",
    text: "Le bien se vend à l’audience. Un avocat inscrit au barreau du tribunal porte vos enchères.",
    href: "/ventes-immobilieres-judiciaires",
    link: "Les ventes judiciaires",
  },
  {
    title: "Chez le notaire",
    text: "À la bougie, le bien est adjugé quand deux feux successifs s’éteignent sans nouvelle enchère. Ou en ligne, par offres, pendant une durée limitée.",
    href: "/encheres-notariales",
    link: "Les enchères notariales",
  },
  {
    title: "Auprès de l’État",
    text: "Les biens dont l’État se sépare se vendent par adjudication, par appel d’offres ou à l’amiable.",
    href: "/ventes-immobilieres-etat",
    link: "Les ventes de l’État",
  },
];

/**
 * Les trois sortes de vente, sur la peinture des trois bougies : la troisième s'allume quand la
 * peinture arrive au milieu de l'écran. Section posée seulement quand les ventes des notaires et de
 * l'État sont au catalogue.
 */
export function HomeSaleKinds() {
  const root = useRef<HTMLElement>(null);
  useScene(root, (section) => ({
    draw: () => {
      section.dataset.candle =
        section.getBoundingClientRect().top < window.innerHeight * 0.12 ? "lit" : "out";
      return false;
    },
  }));
  return (
    <section ref={root} className={scenes.saleKinds} aria-labelledby="sale-kinds-title">
      <div className={scenes.saleKindsHead}>
        <h2 id="sale-kinds-title">
          Tribunal, notaire, État&nbsp;:{" "}
          <span className={styles.ownLine}>trois façons d’acheter.</span>
        </h2>
        <p>
          Une seule recherche les rassemble. Chacune garde ses usages, et Immojudis vous les
          explique avant que vous vous engagiez.
        </p>
      </div>
      <div className={scenes.candles}>
        <div className={scenes.candlesPainting}>
          <HomePainting
            name="06-bougies"
            alt="Peinture : une main allume trois bougies posées près d’un ordinateur portable."
            sizes="(max-width: 860px) 170vw, 100vw"
          />
          <span className={scenes.flame}>
            <HomePainting name="flamme" alt="" sizes="80px" />
          </span>
        </div>
      </div>
      <div className={scenes.saleKindsList}>
        {SALE_KINDS.map(({ title, text, href, link }) => (
          <div key={href}>
            <h3>{title}</h3>
            <p>{text}</p>
            <Link href={href} prefetch={false} className={styles.textLink}>
              {link}
            </Link>
          </div>
        ))}
      </div>
    </section>
  );
}
