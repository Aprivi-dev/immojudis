import { pointGridSize, pointRunPath, type PointGrid } from "@/lib/point-grid";

export type PointSegment = {
  points: number;
  /** Couleur des points (`text-…`) ; sans elle, celle du texte. */
  className?: string;
};

const LIST_GRID: PointGrid = { rows: 10, size: 4, gap: 2 };

/**
 * Montants dessinés en points à compter, bout à bout. Décoratif : le montant est toujours écrit à
 * côté, et la valeur d'un point est dite par la figure ou la liste (`pointLegend`).
 */
export function PointStrip({
  segments,
  grid = LIST_GRID,
  className,
}: {
  segments: readonly PointSegment[];
  grid?: PointGrid;
  className?: string;
}) {
  const total = segments.reduce((sum, { points }) => sum + points, 0);
  const { width, height } = pointGridSize(total, grid);
  if (width === 0) return null;
  let start = 0;
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      fill="none"
      strokeWidth={grid.size}
      strokeDasharray={`${grid.size} ${grid.gap}`}
      shapeRendering="crispEdges"
    >
      {segments.map((segment, index) => {
        const from = start;
        start += segment.points;
        // Seul le bout de la bande peut être une fraction de point.
        const end = index === segments.length - 1 ? start : Math.round(start);
        return (
          <path
            key={index}
            d={pointRunPath(Math.round(from), end, grid)}
            stroke="currentColor"
            className={segment.className}
          />
        );
      })}
    </svg>
  );
}
