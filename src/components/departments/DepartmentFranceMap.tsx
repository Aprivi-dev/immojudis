import type { CSSProperties } from "react";
import { PointMap } from "@/components/PointMap";
import {
  DEPARTMENT_CENTROIDS,
  FRANCE_MAP_EMPTY_RADIUS,
  FRANCE_MAP_HEIGHT,
  FRANCE_MAP_INSET,
  FRANCE_MAP_INSET_DEPARTMENTS,
  FRANCE_MAP_WIDTH,
  franceMapLegendValues,
  franceMapRadius,
  projectInFranceMapInset,
  projectOnFranceMap,
} from "@/lib/department-geography";
import { FRANCE_SHAPE } from "@/lib/department-points.server";
import { cn } from "@/lib/utils";

export type DepartmentMapEntry = { code: string; name: string; path: string; count: number };

const count = new Intl.NumberFormat("fr-FR");

/** Côté minimal de la zone cliquable d'un carré, quelle que soit sa taille à l'écran. */
const MIN_TARGET = "24px";

function salesPhrase(total: number): string {
  if (total === 0) return "aucune vente à venir";
  return `${count.format(total)} ${total > 1 ? "ventes" : "vente"} à venir`;
}

/** Position en pourcentage du cadre de la carte. */
function at(x: number, y: number): CSSProperties {
  const percent = (value: number, size: number) => `${((value / size) * 100).toFixed(2)}%`;
  return { left: percent(x, FRANCE_MAP_WIDTH), top: percent(y, FRANCE_MAP_HEIGHT) };
}

/** Longueur en unités de carte, à l'échelle du cadre (un conteneur de requêtes : `cqw`). */
function mapUnits(value: number): string {
  return `calc(${value.toFixed(2)} * 100cqw / ${FRANCE_MAP_WIDTH})`;
}

/**
 * Carte de France des ventes à venir : un carré par département de métropole, posé sur le centre
 * officiel du département (`DEPARTMENT_CENTROIDS`), d'aire proportionnelle au nombre de ventes ; un
 * carré vide pour un département sans vente. Paris et la petite couronne sont agrandis dans un
 * médaillon. Chaque carré est un lien vers la page du département, avec une info-bulle au survol.
 * Tout est rendu par le serveur, en HTML et CSS (aucun JavaScript) : les carrés sont posés en
 * pourcentage du cadre et dimensionnés en unités de conteneur. La carte complète la liste, qui
 * reste la référence (l'outre-mer n'est que dans la liste).
 *
 * Accessibilité (repasse design n° 21 et 40) : les 96 carrés sont hors de la tabulation (la liste
 * qui suit est la voie clavier, et l'intitulé du groupe le dit) ; le nom de chaque lien reprend le
 * texte de son info-bulle ; la zone cliquable fait au moins 24 px de côté autour d'un petit carré ;
 * en contraste élevé, les carrés pleins restent pleins (couleurs système).
 */
export function DepartmentFranceMap({
  departments,
}: {
  departments: readonly DepartmentMapEntry[];
}) {
  const placed = departments.filter((department) => DEPARTMENT_CENTROIDS[department.code]);
  const maxCount = Math.max(0, ...placed.map((department) => department.count));
  const dots = placed
    .map((department) => {
      const [lat, lon] = DEPARTMENT_CENTROIDS[department.code];
      const inset = FRANCE_MAP_INSET_DEPARTMENTS.has(department.code);
      const point = inset ? projectInFranceMapInset(lat, lon) : projectOnFranceMap(lat, lon);
      const radius = franceMapRadius(department.count, maxCount);
      return { ...department, ...point, inset, radius };
    })
    // Les plus grands carrés d'abord : les petits restent visibles par-dessus.
    .sort(
      (a, b) =>
        (b.radius ?? FRANCE_MAP_EMPTY_RADIUS) - (a.radius ?? FRANCE_MAP_EMPTY_RADIUS) ||
        a.code.localeCompare(b.code),
    );
  const paris = DEPARTMENT_CENTROIDS["75"];
  const parisMark = projectOnFranceMap(paris[0], paris[1]);
  const legend = franceMapLegendValues(maxCount);
  const inset = FRANCE_MAP_INSET;
  const emptySize = `max(8px, ${mapUnits(2 * FRANCE_MAP_EMPTY_RADIUS)})`;

  return (
    <div className="@container w-full">
      <div
        role="group"
        aria-label="Carte de France du nombre de ventes à venir par département. Au clavier, utilisez la liste détaillée des départements qui suit la carte : les carrés de la carte ne sont pas atteints avec la touche Tab."
        className="relative aspect-[1060/1000] w-full"
      >
        <PointMap shape={FRANCE_SHAPE} className="absolute inset-x-0 top-0 text-brand-navy/15" />
        <div
          aria-hidden
          className="absolute border border-rule"
          style={{
            ...at(inset.x, inset.y),
            width: `${(inset.width / FRANCE_MAP_WIDTH) * 100}%`,
            height: `${(inset.height / FRANCE_MAP_HEIGHT) * 100}%`,
          }}
        >
          <span className="absolute top-2 right-3 left-3 text-xs leading-tight font-semibold text-ink-strong @max-lg:hidden">
            Paris et petite couronne
          </span>
        </div>
        <span
          aria-hidden
          className="absolute -translate-x-1/2 -translate-y-1/2 border border-dashed border-ink-soft"
          style={{ ...at(parisMark.x, parisMark.y), width: mapUnits(28), height: mapUnits(24) }}
        />
        {dots.map((dot) => {
          const label = `${dot.name} (${dot.code}) · ${salesPhrase(dot.count)}`;
          const size = dot.radius ? mapUnits(2 * dot.radius) : emptySize;
          // Zone cliquable d'au moins 24 px de côté, centrée sur le carré (WCAG 2.5.8).
          const target = `max(${MIN_TARGET}, ${size})`;
          return (
            <a
              key={dot.code}
              href={dot.path}
              data-code={dot.code}
              tabIndex={-1}
              aria-label={label}
              className="group absolute flex -translate-x-1/2 -translate-y-1/2 items-center justify-center outline-none hover:z-20 focus-visible:z-20"
              style={{ ...at(dot.x, dot.y), width: target, height: target }}
            >
              <span
                aria-hidden
                className={cn(
                  "relative block shrink-0 transition-colors motion-reduce:transition-none forced-colors:forced-color-adjust-none",
                  dot.radius
                    ? "border border-background bg-brand-navy group-hover:bg-gold group-focus-visible:bg-gold group-focus-visible:ring-2 group-focus-visible:ring-brand-navy forced-colors:border-[color:Canvas] forced-colors:bg-[color:CanvasText] forced-colors:group-hover:bg-[color:Highlight]"
                    : "border-2 border-brand-navy/50 bg-background group-hover:border-gold group-focus-visible:border-gold group-focus-visible:ring-2 group-focus-visible:ring-brand-navy forced-colors:border-[color:CanvasText] forced-colors:bg-[color:Canvas] forced-colors:group-hover:border-[color:Highlight]",
                )}
                style={{ width: size, height: size }}
              >
                {dot.inset && dot.radius ? (
                  <span className="absolute top-full left-1/2 -translate-x-1/2 text-xs font-semibold text-ink-strong tabular-nums @max-lg:hidden">
                    {dot.code}
                  </span>
                ) : null}
              </span>
              <span
                aria-hidden
                className="pointer-events-none absolute bottom-full left-1/2 mb-2 hidden -translate-x-1/2 bg-ink-black px-2.5 py-1.5 text-caption font-semibold whitespace-nowrap text-surface group-hover:block group-focus-visible:block"
              >
                {label}
              </span>
            </a>
          );
        })}
      </div>
      <div
        aria-hidden
        className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-caption text-ink-soft"
      >
        {legend.map((value) => {
          const size = mapUnits(2 * (franceMapRadius(value, maxCount) ?? 0));
          return (
            <span key={value} className="inline-flex items-center gap-2">
              <i
                className="inline-block bg-brand-navy forced-colors:bg-[color:CanvasText] forced-colors:forced-color-adjust-none"
                style={{ width: size, height: size }}
              />
              {value === 1 ? "1 vente" : `${count.format(value)} ventes`}
            </span>
          );
        })}
        <span className="inline-flex items-center gap-2">
          <i
            className="inline-block border-2 border-brand-navy/50 bg-background forced-colors:border-[color:CanvasText] forced-colors:bg-[color:Canvas] forced-colors:forced-color-adjust-none"
            style={{ width: emptySize, height: emptySize }}
          />
          Aucune vente à venir
        </span>
        {/* Carte étroite : le titre du médaillon ne tient pas dans le cadre, il passe en légende. */}
        <span className="@lg:hidden">Encadré : Paris et petite couronne, agrandis</span>
      </div>
    </div>
  );
}
