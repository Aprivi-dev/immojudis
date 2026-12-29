import type { ReactNode } from "react";
import { PointStrip } from "@/components/PointStrip";
import type { PointGrid } from "@/lib/point-grid";
import { cn } from "@/lib/utils";

const count = new Intl.NumberFormat("fr-FR");

export type PointCount = {
  key: string;
  label: ReactNode;
  count: number;
  /** Nombre encore provisoire : des points vides. */
  provisional?: boolean;
};

/** Tailles d'un point, de la plus grande à la plus petite : la première qui tient sur une rangée. */
const SIZES = [12, 9, 7, 5];
const gapOf = (size: number) => Math.round(size * 0.4);

/** La grille commune des lignes : une rangée si le plus grand nombre y tient, sinon plusieurs. */
function sharedGrid(max: number, width: number): PointGrid {
  const size = SIZES.find((side) => max * (side + gapOf(side)) <= width) ?? SIZES.at(-1)!;
  const gap = gapOf(size);
  return { rows: Math.ceil((max * (size + gap)) / width), size, gap };
}

/**
 * Des nombres à compter : un libellé, ses points (un par unité) et son nombre. Les lignes partagent la
 * même grille, elles se comparent donc à l'œil.
 */
export function PointCounts({
  items,
  unit,
  width,
  ranked = false,
  className,
}: {
  items: readonly PointCount[];
  /** Mot lu après le nombre par un lecteur d'écran (« ventes »). */
  unit: (value: number) => string;
  /** Largeur du dessin sur un écran large, en pixels : il rétrécit si la place manque. */
  width: number;
  /** Un classement : chaque ligne porte son rang. */
  ranked?: boolean;
  className?: string;
}) {
  const List = ranked ? "ol" : "ul";
  const max = Math.max(1, ...items.map((item) => item.count));
  const strip = (item: PointCount, available: number, visibility: string) => (
    <PointStrip
      segments={[
        {
          points: item.count,
          hollow: item.provisional,
          className: item.provisional ? "text-gold-text" : undefined,
        },
      ]}
      grid={sharedGrid(max, available)}
      longest={max}
      className={visibility}
    />
  );
  return (
    <List className={cn("grid gap-y-3.5", className)}>
      {items.map((item, index) => (
        <li
          key={item.key}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1.5 sm:grid-cols-[minmax(7rem,14rem)_minmax(0,1fr)_auto]"
        >
          <span className="flex min-w-0 items-center gap-x-4">
            {ranked ? (
              <span className="w-5 shrink-0 text-sm text-ink-soft tabular-nums">{index + 1}</span>
            ) : null}
            {item.label}
          </span>
          <span className="max-sm:col-span-2 max-sm:row-start-2">
            {strip(item, 300, "lg:hidden")}
            {strip(item, width, "hidden lg:block")}
          </span>
          <span className="text-right font-semibold tabular-nums">
            {count.format(item.count)}
            <span className="sr-only"> {unit(item.count)}</span>
          </span>
        </li>
      ))}
    </List>
  );
}
