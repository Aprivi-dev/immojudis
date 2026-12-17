"use client";

import Link from "next/link";
import { useId, useMemo } from "react";
import CircleCheck from "lucide-react/dist/esm/icons/circle-check.js";
import CircleHelp from "lucide-react/dist/esm/icons/circle-help.js";
import CircleX from "lucide-react/dist/esm/icons/circle-x.js";
import {
  excludedPointVerdictLabel,
  judgeExcludedPoints,
  type ExcludedPointState,
} from "@/lib/excluded-points";
import {
  EXCLUDED_POINT_LABELS,
  EXCLUDED_POINTS_ANCHOR,
  type ExcludedPoint,
} from "@/lib/excluded-points-list";
import { ACCOUNT_PAGE_LINK } from "@/lib/navigation";
import { visitToPrepare } from "@/lib/sale-key-facts";
import { getSaleProcedure } from "@/lib/sale-procedure";
import type { AuctionSale } from "@/lib/types";
import styles from "./SaleOverview.module.css";

const NOTE =
  "Ce bilan rapproche vos choix de ce que nous avons relevé automatiquement dans l’annonce et les pièces. Il peut être incomplet et ne dit pas si la vente est intéressante : vérifiez les pièces avec votre avocat.";

/**
 * Une forme par état, dans la couleur du texte : l'état se lit sans la couleur, et aucun ne prend
 * le vert ou le rouge d'un avis sur la vente.
 */
const STATE_ICONS: Record<ExcludedPointState, typeof CircleCheck> = {
  compatible: CircleCheck,
  contrary: CircleX,
  unknown: CircleHelp,
};

/**
 * Le bilan « Mes points à écarter » d'une vente : pour chaque point coché, son état et sa raison
 * (`judgeExcludedPoints`). Calculé à l'affichage, dans le navigateur, sur la vente que la fiche a
 * déjà chargée (vue Analyse : procédure et risques sont lus ; occupation et visites aussi, sauf
 * quand la relecture IA les met en cours de vérification) ; rien n'est enregistré ni envoyé.
 */
export function ExcludedPointsReview({
  points,
  sale,
  dateBlocked,
  occupancyBlocked,
}: {
  points: readonly ExcludedPoint[];
  /** La vente telle que la fiche l'affiche : un champ en cours de vérification y est vidé. */
  sale: AuctionSale;
  /** La date est en cours de vérification : la visite n'est pas lue (« Donnée non disponible »). */
  dateBlocked: boolean;
  /** L'occupation est en cours de vérification : elle n'est pas lue (« Donnée non disponible »). */
  occupancyBlocked: boolean;
}) {
  const titleId = useId();
  const judgements = useMemo(
    () =>
      judgeExcludedPoints(
        {
          // Un champ vidé par la relecture n'est pas une absence : `undefined`, pas `null`.
          occupancyStatus: occupancyBlocked ? undefined : sale.occupancy_status,
          procedure: getSaleProcedure(sale),
          visit: dateBlocked ? undefined : visitToPrepare(sale),
          risks: sale.risks,
        },
        points,
      ),
    [dateBlocked, occupancyBlocked, points, sale],
  );

  return (
    <section className={styles.card} aria-labelledby={titleId}>
      <div className={styles.cardHead}>
        <h3 id={titleId}>Mes points à écarter</h3>
      </div>
      <ul className="grid border-t border-line-soft">
        {judgements.map((judgement) => {
          const Icon = STATE_ICONS[judgement.state];
          return (
            <li
              key={judgement.key}
              className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 border-b border-line-soft py-3"
            >
              <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-brand-navy" />
              <div className="grid min-w-0 gap-0.5">
                <strong className="font-semibold">{EXCLUDED_POINT_LABELS[judgement.key]}</strong>
                <span className="text-sm leading-relaxed text-ink-soft [overflow-wrap:anywhere]">
                  {excludedPointVerdictLabel(judgement)}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="text-[13px] leading-normal text-ink-soft">{NOTE}</p>
      <p className="text-sm">
        <Link
          href={`${ACCOUNT_PAGE_LINK.href}#${EXCLUDED_POINTS_ANCHOR}`}
          className="inline-flex min-h-11 items-center text-gold-text underline underline-offset-4"
        >
          Modifier mes points à écarter
        </Link>
      </p>
    </section>
  );
}
