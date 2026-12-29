import { PointStrip } from "@/components/PointStrip";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  OBSERVATORY_SOURCES,
  OBSERVATORY_YEARS,
  observatoryResults,
  PROVISIONAL_YEAR,
  yearLabel,
} from "@/lib/observatory-results.server";

/** Un point sur `count`, au milieu de sa grille. */
function OneIn({ count, rows, size }: { count: number; rows: number; size: number }) {
  const before = Math.floor(count / 2) + Math.floor(rows / 2) - (Math.floor(count / 2) % rows);
  return (
    <PointStrip
      grid={{ rows, size, gap: size * 0.4 }}
      className="h-auto max-w-full"
      segments={[
        { points: before, className: "opacity-30" },
        { points: 1, className: "text-(--accent-point)" },
        { points: count - before - 1, className: "opacity-30" },
      ]}
    />
  );
}

/** « Une vente sur 200 », puis « une sur 400 » : la même hauteur, deux fois plus de points. */
function OneSaleIn() {
  const { une_vente_sur } = observatoryResults();
  const years = [2014, 2023].map((year) => ({
    year,
    // Comme dans la phrase : à la centaine la plus proche.
    count: Math.round(une_vente_sur[year] / 100) * 100,
  }));
  return (
    <div
      className="grid items-end gap-[8%]"
      style={{ gridTemplateColumns: years.map(({ count }) => `${count}fr`).join(" ") }}
    >
      {years.map(({ year, count }) => (
        <div key={year}>
          <OneIn count={count} rows={20} size={15} />
          <p className="mt-3.5 font-semibold">{year}</p>
        </div>
      ))}
    </div>
  );
}

/** Le prix médian d'un logement adjugé, pour un prix de la commune de cent points. */
function TownPrice() {
  const share = Math.round(observatoryResults().rapport_commune_2014_2024.quartiles[1] * 100);
  return (
    <PointStrip
      grid={{ rows: 5, size: 20, gap: 9 }}
      className="h-auto w-full max-w-[36rem]"
      segments={[{ points: share }, { points: 100 - share, className: "opacity-20" }]}
    />
  );
}

/** Un logement revendu sur quatre, contre un sur vingt-cinq. */
function Resales() {
  const { adjuge, ordinaire } = observatoryResults().reventes;
  return (
    <div className="flex flex-wrap items-end gap-x-14 gap-y-6">
      {[
        { label: "Adjugés", ...adjuge.revendus_24_mois },
        { label: "Achetés autrement", ...ordinaire.revendus_24_mois },
      ].map(({ label, part }) => {
        const count = Math.round(100 / Math.round(part * 100));
        return (
          <div key={label}>
            <p className="mb-3.5 font-semibold">{label}</p>
            <PointStrip
              grid={{ rows: count > 10 ? 5 : 1, size: 20, gap: 9 }}
              segments={[
                { points: 1, className: "text-(--accent-point)" },
                { points: count - 1, className: "opacity-20" },
              ]}
            />
          </div>
        );
      })}
    </div>
  );
}

const DRAWINGS: Record<string, () => React.ReactNode> = {
  "une-vente-sur": OneSaleIn,
  "prix-commune": TownPrice,
  reventes: Resales,
};

/** Le dessin d'une phrase du résumé (`[[dessin:…]]`) : ses nombres sont ceux de la phrase. */
export function StudyDrawing({ id }: { id: string }) {
  const Drawing = DRAWINGS[id];
  if (!Drawing) throw new Error(`etude.md : dessin inconnu « ${id} »`);
  return (
    <div aria-hidden>
      <Drawing />
    </div>
  );
}

const POINT_VALUE = 50;
const TOWER_GRID = { rows: 5, size: 14, gap: 6 };

/** Onze ans d'adjudications, une tour de points par an : la même mesure que le premier graphique. */
export function ObservatorySkyline() {
  const { volumes_annee } = observatoryResults();
  return (
    <figure>
      <ol
        aria-label="Adjudications immobilières enregistrées par an en France"
        className="grid grid-cols-11 grid-rows-[auto_auto] gap-x-[3px] sm:gap-x-3 lg:gap-x-6"
      >
        {OBSERVATORY_YEARS.map((year) => {
          const provisional = year === PROVISIONAL_YEAR;
          const points = Math.round(volumes_annee[year].adjudications / POINT_VALUE);
          return (
            <li key={year} className="row-span-2 grid grid-rows-subgrid">
              <PointStrip
                upright
                grid={TOWER_GRID}
                className={cn(
                  "h-auto w-full self-end",
                  provisional && "hidden md:block text-(--gilt)",
                )}
                segments={[{ points, hollow: provisional }]}
              />
              {/* Trop petits pour être vus en contour, les points provisoires d'un téléphone sont pleins. */}
              {provisional ? (
                <PointStrip
                  upright
                  grid={TOWER_GRID}
                  className="h-auto w-full self-end text-(--gilt) md:hidden"
                  segments={[{ points }]}
                />
              ) : null}
              <p className="mt-4 flex items-start gap-1.5 max-md:[writing-mode:vertical-rl] md:mt-5 md:flex-col-reverse md:justify-end">
                <span className="text-sm leading-tight text-ink-soft">{yearLabel(year)}</span>
                <span className="figure text-[1.25rem] leading-none md:text-[clamp(1.375rem,2.2vw,2.25rem)]">
                  {formatNumber(volumes_annee[year].adjudications)}
                </span>
              </p>
            </li>
          );
        })}
      </ol>
      <figcaption className="mt-8 max-w-[118ch] text-sm leading-relaxed text-ink-soft">
        Un point vaut {POINT_VALUE} adjudications. Source : {OBSERVATORY_SOURCES.volumes}. Hors
        Alsace, Moselle et Mayotte.
      </figcaption>
    </figure>
  );
}
