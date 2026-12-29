"use client";

import type { CSSProperties, ReactNode } from "react";
import {
  CEILING_PROFILES,
  CEILING_PROJECTS,
  ceilingsByWorks,
  type CeilingHypotheses,
} from "@/lib/bid-ceiling-engine";
import { formatPrice } from "@/lib/format";
import type { PriceSummaryCeiling } from "./PriceSummaryCard";
import styles from "./SalePriceBand.module.css";

/** « Habiter · Équilibré · sans travaux » : les hypothèses du plafond en une ligne. */
export function hypothesesSummary(h: CeilingHypotheses): string {
  const project = CEILING_PROJECTS.find((item) => item.key === h.project)?.label ?? null;
  const profile =
    h.customMarginPct != null
      ? `marge personnalisée ${h.customMarginPct} %`
      : (CEILING_PROFILES.find((item) => item.key === h.profile)?.label ?? null);
  const works =
    h.works.key === "aucun" || h.works.amount <= 0
      ? "sans travaux"
      : h.works.key === "devis"
        ? `travaux ${formatPrice(h.works.amount)}`
        : (ceilingsByWorks(h)
            .find((row) => row.key === h.works.key)
            ?.label.toLowerCase() ?? `travaux ${formatPrice(h.works.amount)}`);
  return [project, profile, works].filter(Boolean).join(" · ");
}

/**
 * Tête du bandeau du prix (offre Analyse) : l'enchère plafond en grand, son écart avec la mise à prix
 * (dit en toutes lettres, sans conseil), le niveau de prudence et le résumé des hypothèses, avec un
 * lien pour les modifier. Les montants comparés sont dans la légende de `SalePriceFigure`.
 */
export function AnalysisLead({
  label,
  ceiling,
  startLabel,
  profilePicker,
  hypotheses,
  modifyHref,
}: {
  label: ReactNode;
  ceiling: PriceSummaryCeiling | null;
  /** « Mise à prix », « Première offre possible », « Prix publié ». */
  startLabel: string;
  /** Le choix du niveau de prudence, qui recalcule le plafond ; absent sans plafond chiffré. */
  profilePicker: ReactNode;
  /** Le résumé des hypothèses ; absent sans plafond chiffré. */
  hypotheses: string | null;
  modifyHref: string;
}) {
  const startTerm = startLabel.toLowerCase();
  const gap = ceiling?.kind === "amount" ? (ceiling.startGap ?? null) : null;
  return (
    <>
      <div className={`title-row ${styles.label}`}>{label}</div>
      {ceiling?.kind === "amount" ? (
        <BandAmount amount={ceiling.amount} />
      ) : (
        <p className={`title-section ${styles.amountText}`}>
          {ceiling?.kind === "note"
            ? ceiling.note
            : (ceiling?.action ?? "Non disponible pour cette vente")}
        </p>
      )}
      {gap != null ? (
        <p className={styles.gap}>
          {gap > 0
            ? `+${formatPrice(gap)} par rapport à la ${startTerm}`
            : gap === 0
              ? `Égale à la ${startTerm}`
              : `${formatPrice(-gap)} sous la ${startTerm}, à ces hypothèses`}
        </p>
      ) : null}
      {profilePicker ? <div className="mt-4">{profilePicker}</div> : null}
      <p className={styles.note}>
        Votre analyse
        {hypotheses ? (
          <>
            {" : "}
            {hypotheses} ·{" "}
            <a href={modifyHref} className={styles.link} aria-label="Modifier les hypothèses">
              Modifier
            </a>
          </>
        ) : null}
      </p>
    </>
  );
}

/** Le montant principal du bandeau, sur toute la largeur de sa colonne. */
export function BandAmount({ amount }: { amount: number }) {
  const text = formatPrice(amount);
  return (
    <p className={styles.amount} style={{ "--length": text.length } as CSSProperties}>
      {text}
    </p>
  );
}
