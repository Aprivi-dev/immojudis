"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatPrice } from "@/lib/format";
import { RollingAmount } from "./RollingAmount";
import type { SaleDetailAction } from "./sale-detail-anchors";
import styles from "./SaleOverview.module.css";

/** Là où la barre s'affiche : `SaleOverview.module.css` la masque à partir de 1024 px. */
const MOBILE_BAR_MEDIA = "(max-width: 1023.98px)";

/**
 * Sous 1024 px (téléphone et tablette), le plafond, le prix de départ et l'action principale restent
 * à portée une fois les boutons du panneau de décision (`[data-hero-actions]`) passés au-dessus de
 * l'écran ; pas avant de les avoir atteints (repasse design n° 43). Au-delà, ce panneau, collant,
 * garde les montants en vue. Sans action (partie du prix), la barre garde les deux montants : on ajuste les hypothèses sans
 * perdre le plafond de vue. Sa feuille de style publie sa hauteur, que `src/styles.css` réserve au
 * défilement : un élément pris au clavier ne passe pas dessous (WCAG 2.4.11).
 */
export function MobileActionBar({
  priceLabel,
  price,
  ceiling = null,
  action,
  dossier = null,
}: {
  priceLabel: string;
  price: number | null;
  /** Le plafond calculé ; absent s'il n'y en a pas (ou s'il est en cours de vérification). */
  ceiling?: number | null;
  action: SaleDetailAction | null;
  /**
   * Offre Analyse : « plafond · Mon dossier ». Le plafond en grand avec sa légende (« votre plafond ·
   * 27 nov. »), et le bouton qui ouvre le dossier de travail à la place de l'action principale.
   */
  dossier?: { caption: string; onOpen: () => void } | null;
}) {
  const [heroActionsPassed, setHeroActionsPassed] = useState(false);
  useEffect(() => {
    const target = document.querySelector("[data-hero-actions]");
    if (!target || typeof IntersectionObserver === "undefined") return;
    let passed = false;
    const update = (next: boolean) => {
      if (next === passed) return;
      passed = next;
      setHeroActionsPassed(next);
    };
    const observer = new IntersectionObserver(([entry]) =>
      update(!entry.isIntersecting && entry.boundingClientRect.top < 0),
    );
    observer.observe(target);
    // Un saut instantané (lien vers une ancre) peut faire passer les boutons de sous
    // l'écran à au-dessus sans image intermédiaire : l'observateur, qui ne les voit jamais à
    // l'écran, ne signale rien. Le défilement recalcule donc aussi, seulement là où la barre peut
    // s'afficher (sans `matchMedia`, partout).
    const barShown =
      typeof window.matchMedia === "function" ? window.matchMedia(MOBILE_BAR_MEDIA) : null;
    const onScroll = () => {
      if (barShown && !barShown.matches) return;
      update(target.getBoundingClientRect().bottom < 0);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  const visible = (Boolean(action) || ceiling != null || Boolean(dossier)) && heroActionsPassed;
  if (!visible) return null;
  return (
    <>
      {/* Réserve la hauteur de la barre en bas de page : elle ne recouvre pas le pied de page. */}
      <div aria-hidden className="h-20 min-[1024px]:hidden" />
      <div className={styles.mobileBar} data-testid="mobile-action-bar">
        {dossier && ceiling != null ? (
          <>
            <p className={styles.mobileBarDossier}>
              <strong>
                <RollingAmount amount={ceiling} />
              </strong>
              <span>{dossier.caption}</span>
            </p>
            <button type="button" className={styles.mobileBarAction} onClick={dossier.onOpen}>
              Mon dossier
            </button>
          </>
        ) : (
          <>
            <p className={styles.mobileBarPrices}>
              {ceiling != null ? (
                <span className={styles.mobileBarPrice}>
                  Plafond
                  <strong className={styles.mobileBarCeiling}>
                    <RollingAmount amount={ceiling} />
                  </strong>
                </span>
              ) : null}
              <span className={styles.mobileBarPrice}>
                {priceLabel}
                <strong>{price != null ? formatPrice(price) : "À confirmer"}</strong>
              </span>
            </p>
            {action ? (
              action.href.startsWith("#") ? (
                <a href={action.href} className={styles.mobileBarAction}>
                  {action.label}
                </a>
              ) : (
                <Link href={action.href} className={styles.mobileBarAction}>
                  {action.label}
                </Link>
              )
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
