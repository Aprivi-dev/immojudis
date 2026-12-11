"use client";

import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import {
  SALE_DETAIL_SECTIONS,
  SALE_DETAIL_STEPS,
  sectionTitleId,
  type SaleDetailSection,
  type SaleDetailStepId,
} from "@/components/sale-detail/sale-detail-anchors";
import panelStyles from "./SaleDetailPanels.module.css";
import styles from "./SaleDetailLayout.module.css";

/**
 * Une étape de la fiche (`SALE_DETAIL_STEPS`) : ses sections, dans l'ordre. Sous 1024 px, seule
 * l'étape active est affichée ; à l'impression et au-delà, toutes.
 */
export function SaleDetailStep({
  id,
  active,
  children,
}: {
  id: SaleDetailStepId;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <div className={styles.step} data-sale-step={id} data-active={active ? "" : undefined}>
      {children}
    </div>
  );
}

/**
 * Une section de la fiche. Le titre est un `h2`, que la barre d'étapes prend au clavier ; l'id de la
 * section est la cible des ancres (`sale-detail-anchors.ts`). La section qui ouvre une étape en porte
 * le numéro (« 01 »…).
 */
export function DetailSection({
  id,
  title,
  intro,
  children,
}: {
  id: SaleDetailSection;
  /** Titre propre à la vente (« Prix et offre plafond »…) ; absent : celui de la section. */
  title?: string;
  /** Texte sous le titre ; absent : la question de la section. */
  intro?: ReactNode;
  children: ReactNode;
}) {
  const section = SALE_DETAIL_SECTIONS.find((item) => item.id === id)!;
  const stepNumber = SALE_DETAIL_STEPS.find((step) => step.sections[0] === id)?.number;
  const titleId = sectionTitleId(id);
  return (
    <section id={id} className={styles.section} aria-labelledby={titleId}>
      <p className={styles.sectionNumber} aria-hidden>
        {stepNumber}
      </p>
      <div className={styles.sectionBody}>
        <h2 id={titleId} className={styles.sectionTitle} tabIndex={-1}>
          {title ?? section.label}
        </h2>
        <p className={styles.sectionIntro}>{intro ?? section.question}</p>
        <div className={styles.sectionContent}>{children}</div>
      </div>
    </section>
  );
}

/**
 * Un bloc replié d'une section : son titre et, s'il y a lieu, une ligne qui dit ce qu'il contient.
 * Replié, son contenu n'est pas affiché, donc `WhenNear` ne le charge qu'à l'ouverture. Non contrôlé
 * par React : `revealAnchor` l'ouvre directement quand une ancre y mène. À poser dans `.folds`.
 */
export function Fold({
  id,
  title,
  summary,
  children,
}: {
  id?: string;
  title: string;
  summary?: string;
  children: ReactNode;
}) {
  return (
    <details id={id} className={panelStyles.disclosure}>
      <summary>
        <h3 className={styles.foldTitle}>{title}</h3>
        {summary ? <span className={styles.foldSummary}>{summary}</span> : null}
      </summary>
      {children}
    </details>
  );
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
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  // Une fois demandé par une ancre, le bloc reste monté.
  if (force && !near) setNear(true);
  useEffect(() => {
    if (near) return;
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
