import Link from "next/link";
import { PointMap, pointMapPosition } from "@/components/PointMap";
import type { LatLng } from "@/lib/department-geography";
import { tribunalPlace, type PointShape } from "@/lib/department-points.server";
import { tribunalPlaceName, type TribunalPage } from "@/lib/tribunal-pages";
import { cn } from "@/lib/utils";

/** Un tribunal et l'adresse de sa page. */
type MapCourt = Pick<TribunalPage, "activity" | "path">;

type Court = { page: MapCourt; place: LatLng; name: string };

/** Largeur d'une étiquette et hauteur d'une ligne, en cases de la grille, à la taille d'un téléphone. */
const labelColumns = (name: string) => name.length * 0.72 + 2.4;
const LABEL_ROWS = 2.2;

/**
 * De quel côté de son repère écrire chaque tribunal : à droite, à gauche si la place manque, `null`
 * quand son nom couvrirait une vente, un autre repère ou un autre nom (il reste dans la liste de la
 * page).
 */
function labelSides(
  shape: PointShape,
  courts: readonly Court[],
  sales: readonly LatLng[],
): (("right" | "left") | null)[] {
  const markerAt = (place: LatLng) => {
    const { column, row } = shape.locate(place);
    return { from: column - 1, to: column + 1, row };
  };
  const markers = courts.map(({ place }) => markerAt(place));
  const salePoints = sales.map(markerAt);
  const placed: typeof markers = [];
  return courts.map(({ place, name }, index) => {
    const { column, row } = shape.locate(place);
    const width = labelColumns(name);
    // Une vente sous le repère lui-même est déjà couverte : elle n'empêche pas d'écrire le nom.
    const visibleSales = salePoints.filter(
      (sale) => Math.abs(sale.from + 1 - column) >= 1 || Math.abs(sale.row - row) >= 1,
    );
    for (const side of ["right", "left"] as const) {
      const from = side === "right" ? column - 1 : column - width;
      const to = from + width + 1;
      if (from < -2 || to > shape.columns + 2) continue;
      const others = markers.filter((_, other) => other !== index);
      const covers = [...others, ...visibleSales, ...placed].some(
        (label) => Math.abs(label.row - row) < LABEL_ROWS && from < label.to && to > label.from,
      );
      if (covers) continue;
      placed.push({ from, to, row });
      return side;
    }
    return null;
  });
}

/** Le département en points : une vente par point allumé, un repère noir par tribunal. */
export function DepartmentPointMap({
  shape,
  sales = [],
  tribunals,
  className,
}: {
  shape: PointShape;
  sales?: readonly LatLng[];
  tribunals: readonly MapCourt[];
  className?: string;
}) {
  const courts = tribunals.flatMap((page) => {
    const place = tribunalPlace(page.activity);
    const { searchName, name } = page.activity;
    return place ? [{ page, place, name: tribunalPlaceName(searchName || name) }] : [];
  });
  const sides = labelSides(shape, courts, sales);
  return (
    <PointMap shape={shape} sales={sales} className={cn("text-brand-navy/30", className)}>
      {courts.map(({ page, place, name }, index) => {
        const side = sides[index];
        return side ? (
          <Link
            key={page.activity.code}
            href={page.path}
            style={pointMapPosition(shape, place)}
            className={cn(
              "group absolute flex min-h-11 -translate-y-1/2 items-center gap-1.5 text-sm font-semibold whitespace-nowrap",
              side === "right"
                ? "-translate-x-2"
                : "-translate-x-[calc(100%-0.5rem)] flex-row-reverse",
            )}
          >
            <span aria-hidden className="size-4 bg-ink-black outline-4 outline-background" />
            <span className="bg-ink-black px-2 py-0.5 text-surface group-hover:bg-brand-navy">
              <span className="sr-only">Tribunal :</span> {name}
            </span>
          </Link>
        ) : (
          <span
            key={page.activity.code}
            aria-hidden
            style={pointMapPosition(shape, place)}
            className="absolute size-4 -translate-1/2 bg-ink-black outline-4 outline-background"
          />
        );
      })}
    </PointMap>
  );
}
