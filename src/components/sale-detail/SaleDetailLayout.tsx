"use client";

import { Suspense, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { partTitleId, type SaleDetailPart } from "@/components/sale-detail/sale-detail-anchors";
import styles from "./SaleDetailLayout.module.css";

/**
 * La fiche d'un compte : l'identité du bien et le dossier à gauche, la décision à droite. À partir de
 * 1024 px, le panneau de décision reste à l'écran pendant la lecture ; en dessous, il suit la photo et
 * `MobileActionBar` prend le relais.
 */
export function SaleDetailColumns({
  identity,
  visual,
  offer = null,
  decision,
  children,
}: {
  /** Retour, titre, adresse, actions. */
  identity: ReactNode;
  /** La photo du bien ou la vue 360°. */
  visual: ReactNode;
  /** La carte qui ouvre une vente fermée : avant le panneau de décision, sur mobile aussi. */
  offer?: ReactNode;
  decision: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={styles.columns} data-under-header="">
      <div className={styles.identity}>
        <div className={styles.identityText}>{identity}</div>
        {visual}
        {offer ? <div className={styles.offer}>{offer}</div> : null}
      </div>
      <div className={styles.decision}>{decision}</div>
      <div className={styles.dossier}>{children}</div>
    </div>
  );
}

/** Une partie de la fiche. Son id est la cible du sommaire et des ancres (`sale-detail-anchors.ts`). */
export function DetailPart({
  id,
  title,
  action,
  children,
}: {
  id: SaleDetailPart;
  title: string;
  /** Une action sur toute la partie, au bout de la ligne du titre. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={partTitleId(id)} className={styles.part}>
      <div className={styles.head}>
        <h2 id={partTitleId(id)} className="title-section" tabIndex={-1}>
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * Un bloc replié : son titre et, s'il y a lieu, une ligne qui dit ce qu'il contient. Replié, son
 * contenu n'est pas affiché, donc `WhenNear` ne le charge qu'à l'ouverture. Non contrôlé par React :
 * `revealAnchor` l'ouvre directement quand une ancre y mène. À poser dans `Folds`.
 */
export function Fold({
  id,
  title,
  summary,
  summaryRef,
  children,
}: {
  id?: string;
  title: string;
  summary?: string;
  /** La ligne du repli : elle reçoit le focus quand ce qui l'avait disparaît. */
  summaryRef?: Ref<HTMLElement>;
  children: ReactNode;
}) {
  return (
    <details id={id} className={styles.fold}>
      <summary className="ruled-link" ref={summaryRef}>
        <span>
          <h3 className={styles.foldTitle}>{title}</h3>
          {summary ? <span className={styles.foldSummary}>{summary}</span> : null}
        </span>
      </summary>
      <div className={styles.foldContent}>{children}</div>
    </details>
  );
}

/** Une liste de blocs repliés, entre filets. */
export function Folds({ children }: { children: ReactNode }) {
  return <div className={styles.folds}>{children}</div>;
}

/**
 * Monte un bloc lourd (chargé à la demande) quand sa place approche de l'écran, à 800 px près, ou
 * dès qu'une ancre le demande (`force`) : la fiche sur une seule page garde le chargement différé
 * des anciens onglets, et le JavaScript comme les requêtes de ces blocs n'arrivent qu'à l'approche.
 * Sans `IntersectionObserver` (vieux navigateur, rendu de test), le bloc est monté tout de suite.
 *
 * Le bloc est souvent du code téléchargé à ce moment-là (`next/dynamic`) : la frontière `Suspense`
 * garde l'emplacement réservé le temps du téléchargement. Sans elle, l'attente remonte jusqu'à la
 * frontière de la fiche entière, qui disparaît derrière son squelette : la page rétrécit d'un coup
 * et le lecteur se retrouve en bas.
 */
export function WhenNear({
  force = false,
  placeholder,
  minHeight = 240,
  children,
}: {
  force?: boolean;
  /** Ce qui tient la place du bloc avant son montage (texte court). */
  placeholder: string;
  minHeight?: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Le premier rendu du navigateur réserve la place, comme le serveur : un écart ferait jeter le HTML de la fiche.
  const [near, setNear] = useState(false);
  // Une fois demandé par une ancre, le bloc reste monté.
  if (force && !near) setNear(true);
  useEffect(() => {
    if (near) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "800px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near]);
  const reserved = (
    <div ref={ref} className={styles.deferred} style={{ minHeight }}>
      <p>{placeholder}</p>
    </div>
  );
  return near ? <Suspense fallback={reserved}>{children}</Suspense> : reserved;
}
