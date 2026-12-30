import type { ReactNode } from "react";
import type { LatLng } from "@/lib/department-geography";
import { litPoints, type PointShape } from "@/lib/department-points.server";
import { cn } from "@/lib/utils";

/** Côté d'un point dans sa case, et ce qui le sépare du suivant. */
const POINT = 0.68;
const GAP = 1 - POINT;

/**
 * La France ou un département dessiné en points, un point allumé par vente à l'endroit de sa commune
 * (docs/design/fondations.md). Rendu par le serveur, sans JavaScript. Décoratif : tout ce qu'il montre est
 * écrit à côté. `children` se pose dessus avec `pointMapPosition`.
 */
export function PointMap({
  shape,
  sales = [],
  className,
  children,
}: {
  shape: PointShape;
  /** Lieu de chaque vente à allumer. */
  sales?: readonly LatLng[];
  /** Porte la hauteur à ne pas dépasser : `[--map-height:24rem]`. Sinon, toute la largeur. */
  className?: string;
  children?: ReactNode;
}) {
  const lit = sales.length > 0 ? litPoints(shape, sales) : "";
  const width = shape.columns - GAP;
  const height = shape.rows - GAP;
  return (
    <div
      className={cn("relative", className)}
      style={{
        aspectRatio: `${width} / ${height}`,
        width: `min(100%, calc(var(--map-height, 100vw) * ${(width / height).toFixed(4)}))`,
      }}
    >
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${width} ${height}`}
        fill="none"
        stroke="currentColor"
        strokeWidth={POINT}
        strokeDasharray={`${POINT} ${GAP}`}
        className="block size-full"
      >
        <g transform={`translate(0 ${POINT / 2})`}>
          <path d={shape.points} />
          {lit ? <path d={lit} className="text-gold" stroke="currentColor" /> : null}
        </g>
      </svg>
      {children}
    </div>
  );
}

/** Place d'un lieu sur le dessin, en pourcentage, pour un élément posé par-dessus. */
export function pointMapPosition(shape: PointShape, place: LatLng) {
  const { column, row } = shape.locate(place);
  return {
    left: `${((column / shape.columns) * 100).toFixed(2)}%`,
    top: `${((row / shape.rows) * 100).toFixed(2)}%`,
  };
}
