"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import styles from "./DossierInsights.module.css";

/**
 * Sur téléphone, les règles générales de la loi se replient sous leur titre : elles occupaient la
 * plus grande partie de l'étape « Démarches ». Ce qui vaut pour la vente (dates, montants) et les
 * avertissements restent hors du repli. `screen` : une impression, même sur du papier étroit, garde
 * la forme dépliée.
 */
export function useLawFolds(): boolean {
  return useMediaQuery("screen and (max-width: 767px)");
}

/**
 * Règles de la loi repliées sous `summary` (texte ou titre, pas de paragraphe). `<details>` natif :
 * le contenu reste dans la page, pour le clavier, la recherche du navigateur et les ancres
 * (`keepPendingAnchor` ouvre le repli qui contient sa cible). L'impression l'ouvre le temps d'imprimer.
 */
export function LawFold({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const fold = ref.current;
    if (!fold) return;
    let openedForPrint = false;
    const beforePrint = () => {
      openedForPrint ||= !fold.open;
      fold.open = true;
    };
    const afterPrint = () => {
      if (openedForPrint) fold.open = false;
      openedForPrint = false;
    };
    window.addEventListener("beforeprint", beforePrint);
    window.addEventListener("afterprint", afterPrint);
    return () => {
      window.removeEventListener("beforeprint", beforePrint);
      window.removeEventListener("afterprint", afterPrint);
    };
  }, []);
  return (
    <details ref={ref} className={styles.fold}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

/**
 * Une règle de la loi : le texte général, que la fiche replie sur téléphone, puis l'avertissement ou
 * ce qui vaut pour cette vente, jamais replié. L'un des deux peut manquer.
 */
type LawRule = {
  detail: string | null;
  caution: string | null;
  source: { label: string; url: string } | null;
};

/** Ce qui se replie d'une règle : son texte général et sa source ; `null` sans texte général. */
export function foldedPart<Rule extends LawRule>(rule: Rule): Rule | null {
  return rule.detail ? { ...rule, caution: null } : null;
}

/** Ce qui reste lu sous le repli : l'avertissement, avec la source quand elle n'est pas repliée. */
export function shownPart<Rule extends LawRule>(rule: Rule): Rule | null {
  if (!rule.caution) return null;
  return rule.detail ? { ...rule, detail: null, source: null } : rule;
}

/** Le texte d'une règle, puis l'article cité, lié à Légifrance. */
export function LawText({ rule }: { rule: LawRule }) {
  return (
    <>
      <p className={styles.itemDetail}>{[rule.detail, rule.caution].filter(Boolean).join(" ")}</p>
      {rule.source ? (
        <p className={styles.source}>
          <a href={rule.source.url} target="_blank" rel="noopener noreferrer">
            {rule.source.label}
          </a>
        </p>
      ) : null}
    </>
  );
}
