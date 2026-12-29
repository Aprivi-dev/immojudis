import type { ReactNode } from "react";
import { PointStrip } from "@/components/PointStrip";
import { formatPrice } from "@/lib/format";
import { pointLegend, pointValueFor } from "@/lib/point-grid";
import { FREE_VALUE_LABEL, FREE_VALUE_REASON, type FreeValueReason } from "./PriceSummaryCard";
import styles from "./SalePriceBand.module.css";

const FIGURE_GRID = { rows: 10, size: 20, gap: 10 };
/** Trente colonnes de dix points au plus : la figure tient dans la moitié droite du bandeau. */
const MAX_POINTS = 300;

type Amount = {
  label: ReactNode;
  amount: number;
  /** Classe de couleur des points et de la légende. */
  className: string;
  hollow?: boolean;
};

/**
 * Le prix de départ, le plafond et la valeur du bien dans une seule grille de points, du plus petit au
 * plus grand : chaque montant prend la suite du précédent. La légende écrit les montants ; ce que ce
 * compte ne lit pas n'est pas dessiné.
 */
export function SalePriceFigure({
  startLabel,
  startingPrice,
  ceiling,
  value,
  valueWithheld,
}: {
  startLabel: string;
  startingPrice: number | null;
  ceiling: number | null;
  /** La valeur estimée, quand ce compte lit un montant. */
  value: number | null;
  /** Bien occupé ou d'occupation inconnue : la valeur est celle d'un bien libre, avec le motif. */
  valueWithheld: FreeValueReason | null;
}) {
  const amounts: Amount[] = [
    ...(startingPrice
      ? [{ label: startLabel, amount: startingPrice, className: styles.start }]
      : []),
    ...(ceiling ? [{ label: "Plafond", amount: ceiling, className: styles.limit }] : []),
    ...(value
      ? [
          {
            label: valueWithheld ? FREE_VALUE_LABEL : "Valeur estimée",
            amount: value,
            className: styles.value,
            hollow: true,
          },
        ]
      : []),
  ].sort((a, b) => a.amount - b.amount);
  if (!amounts.length) return null;
  const pointValue = pointValueFor(amounts.at(-1)!.amount, MAX_POINTS);
  return (
    <figure>
      <PointStrip
        grid={FIGURE_GRID}
        className="h-auto max-w-full"
        segments={amounts.map(({ amount, className, hollow }, index) => ({
          points: (amount - (amounts[index - 1]?.amount ?? 0)) / pointValue,
          className,
          hollow,
        }))}
      />
      <figcaption>
        <ul className={styles.legend}>
          {amounts.map(({ label, amount, className, hollow }) => (
            <li key={className}>
              <i aria-hidden className={`${className} ${hollow ? styles.hollow : ""}`} />
              {label} <b>{formatPrice(amount)}</b>
            </li>
          ))}
        </ul>
        <p className={styles.note}>
          {pointLegend(pointValue)}.
          {value && valueWithheld ? ` ${FREE_VALUE_REASON[valueWithheld]}` : null}
        </p>
      </figcaption>
    </figure>
  );
}
