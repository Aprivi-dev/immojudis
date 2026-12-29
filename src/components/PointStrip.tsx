import { useId } from "react";
import { pointGridSize, pointRunPath, type PointGrid } from "@/lib/point-grid";

type PointSegment = {
  points: number;
  /** Couleur des points (`text-…`) ; sans elle, celle du texte. */
  className?: string;
  /** Points vides, en contour : un montant de repère, pas un montant à payer. */
  hollow?: boolean;
};

const LIST_GRID: PointGrid = { rows: 10, size: 4, gap: 2 };

/**
 * Montants dessinés en points à compter, bout à bout. Décoratif : le montant est toujours écrit à
 * côté, et la valeur d'un point est dite par la figure ou la liste (`pointLegend`).
 */
export function PointStrip({
  segments,
  grid = LIST_GRID,
  upright = false,
  longest,
  className,
}: {
  segments: readonly PointSegment[];
  grid?: PointGrid;
  /** Debout : les rangées de `grid` deviennent des colonnes, remplies depuis le bas. */
  upright?: boolean;
  /**
   * Points de la plus longue bande d'une liste. Quand la place manque, toutes ses bandes rétrécissent
   * alors du même facteur : aucune n'est coupée, et elles se comparent toujours.
   */
  longest?: number;
  className?: string;
}) {
  const total = segments.reduce((sum, { points }) => sum + points, 0);
  const { width: length, height: breadth } = pointGridSize(total, grid);
  const [width, height] = upright ? [breadth, length] : [length, breadth];
  const hollowId = useId();
  if (length === 0) return null;
  const pitch = grid.size + grid.gap;
  const line = Math.max(1, grid.size / 13);
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={
        longest === undefined
          ? undefined
          : {
              width: `${(100 * width) / pointGridSize(longest, grid).width}%`,
              maxWidth: width,
              height: "auto",
            }
      }
      className={className}
      fill="none"
      strokeWidth={grid.size}
      strokeDasharray={`${grid.size} ${grid.gap}`}
      shapeRendering="crispEdges"
    >
      <g transform={upright ? `matrix(0 -1 1 0 0 ${height})` : undefined}>
        {segments.map((segment, index) => {
          const start = segments.slice(0, index).reduce((sum, { points }) => sum + points, 0);
          // Seul le bout de la bande peut être une fraction de point.
          const end = index === segments.length - 1 ? total : Math.round(start + segment.points);
          const path = pointRunPath(Math.round(start), end, grid);
          return segment.hollow ? (
            <g key={index} className={segment.className}>
              <pattern
                id={`${hollowId}-${index}`}
                width={pitch}
                height={pitch}
                patternUnits="userSpaceOnUse"
              >
                <rect
                  x={line / 2}
                  y={line / 2}
                  width={grid.size - line}
                  height={grid.size - line}
                  stroke="currentColor"
                  strokeWidth={line}
                  strokeDasharray="none"
                />
              </pattern>
              <path d={path} stroke={`url(#${hollowId}-${index})`} strokeDasharray="none" />
            </g>
          ) : (
            <path key={index} d={path} stroke="currentColor" className={segment.className} />
          );
        })}
      </g>
    </svg>
  );
}
