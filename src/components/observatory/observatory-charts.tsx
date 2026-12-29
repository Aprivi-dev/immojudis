import type { ReactNode } from "react";
import { formatNumber, formatPercent, formatPrice } from "@/lib/format";
import { typeset } from "@/lib/french-typesetting";
import {
  departmentTrends,
  formatChange,
  isDeclineConfirmed,
} from "@/lib/observatory-departments.server";
import {
  OBSERVATORY_SOURCES,
  OBSERVATORY_YEARS,
  observatoryResults,
  PROVISIONAL_YEAR,
} from "@/lib/observatory-results.server";

/**
 * Les graphiques de l'observatoire : titre, source, valeurs et tracé, tirés des résultats. Chaque tracé est
 * fait pour deux largeurs (colonne de texte, téléphone) au lieu d'être réduit, pour que ses textes gardent
 * leur taille. Les couleurs sont les jetons du site : `src/jobs/observatory-files.tsx` les remplace par leur
 * valeur dans les fichiers à télécharger.
 */
export type ObservatoryTable = {
  headers: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
};

type Drawing = { height: number; marks: ReactNode };

export type ObservatoryChart = {
  id: string;
  /** Le résultat, en une phrase. */
  title: string;
  /** Ce qui est mesuré, et comment lire les signes. */
  reading: string;
  source: string;
  table: ObservatoryTable;
  draw: (width: number) => Drawing;
};

export const CHART_WIDTHS = { wide: 680, narrow: 320 } as const;

/** Série dont parle le graphique, puis série de repère (contrôle des couleurs : paire distincte). */
const ACCENT = "var(--gold-text)";
const CONTEXT = "var(--gold)";
const INK = "var(--foreground)";
const SOFT = "var(--ink-soft)";
const GRID = "var(--line-soft)";
const SURFACE = "var(--surface)";
const FONT_SIZE = 12;

/** D'un seul tenant : la ligne de source se coupe avant, jamais au milieu. */
const UNCOVERED = "Hors Alsace, Moselle et Mayotte.".replaceAll(" ", "\u00a0");
const CENSUS_SOURCE = `${OBSERVATORY_SOURCES.volumes}. ${UNCOVERED}`;

function Label({
  bold,
  soft,
  ...props
}: React.SVGProps<SVGTextElement> & { bold?: boolean; soft?: boolean }) {
  // Une valeur (en gras) se détache des repères qu'elle croise par un liseré du fond.
  const halo = bold ? { stroke: SURFACE, strokeWidth: 4, paintOrder: "stroke" } : null;
  return (
    <text
      fontSize={FONT_SIZE}
      fontWeight={bold ? 700 : 500}
      fill={soft ? SOFT : INK}
      {...halo}
      {...props}
    />
  );
}

/** Un trait de repère de l'échelle des valeurs, et son étiquette. */
function Gridline({ x1, x2, y, label }: { x1: number; x2: number; y: number; label: string }) {
  return (
    <>
      <line x1={x1} x2={x2} y1={y} y2={y} stroke={GRID} />
      <Label soft x={x1 - 6} y={y + 4} textAnchor="end">
        {label}
      </Label>
    </>
  );
}

/** Années de l'axe : une sur deux quand la place manque. Celle qui est provisoire le dit. */
function YearAxis({ x, y, narrow }: { x: (year: number) => number; y: number; narrow: boolean }) {
  return OBSERVATORY_YEARS.filter((year) => !narrow || year % 2 === 0).map((year) => (
    <Label key={year} soft x={x(year)} y={y} textAnchor="middle">
      {year}
      {year === PROVISIONAL_YEAR ? (
        <tspan x={x(year)} dy={14}>
          {narrow ? "(prov.)" : "(provisoire)"}
        </tspan>
      ) : null}
    </Label>
  ));
}

const yearLabel = (year: number) =>
  year === PROVISIONAL_YEAR ? `${year} (provisoire)` : String(year);

const share = (value: number) => formatPercent(value * 100);

function volumes(): ObservatoryChart {
  const { volumes_annee, evolutions } = observatoryResults();
  const count = (year: number) => volumes_annee[year].adjudications;
  return {
    id: "volumes-annee",
    title: `${formatNumber(count(2014))} adjudications en 2014, ${formatNumber(count(2023))} en 2023 : ${formatPercent(-evolutions["2014-2023"].pct)} de moins`,
    reading:
      "Adjudications immobilières enregistrées par an en France. Barre hachurée : 2024, année provisoire.",
    source: CENSUS_SOURCE,
    table: {
      headers: ["Année", "Adjudications"],
      rows: OBSERVATORY_YEARS.map((year) => [yearLabel(year), formatNumber(count(year))]),
    },
    draw(width) {
      const narrow = width < CHART_WIDTHS.wide;
      const left = 44;
      const top = 14;
      const bottom = 224;
      // La marge de droite laisse sa place à « (provisoire) ».
      const slot = (width - left - 8) / OBSERVATORY_YEARS.length;
      const bar = Math.min(24, slot * 0.66);
      const x = (year: number) => left + slot * (year - OBSERVATORY_YEARS[0] + 0.5);
      const y = (value: number) => bottom - (value / 6000) * (bottom - top);
      // Les deux largeurs sont dans la même page : chacune a son motif.
      const hatch = `hachures-${width}`;
      // Sur téléphone, deux années voisines n'ont pas la place de leurs deux nombres.
      const labelled = narrow ? [2014, 2016, 2023] : OBSERVATORY_YEARS;
      return {
        height: bottom + 40,
        marks: (
          <>
            <defs>
              <pattern
                id={hatch}
                width={6}
                height={6}
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <rect width={6} height={6} fill={SURFACE} />
                <rect width={2.5} height={6} fill={ACCENT} />
              </pattern>
            </defs>
            {[0, 2000, 4000, 6000].map((tick) => (
              <Gridline key={tick} x1={left} x2={width} y={y(tick)} label={formatNumber(tick)} />
            ))}
            {OBSERVATORY_YEARS.map((year) => {
              const provisional = year === PROVISIONAL_YEAR;
              const height = bottom - y(count(year));
              const inset = provisional ? 0.75 : 0;
              const x0 = x(year) - bar / 2 + inset;
              const w = bar - 2 * inset;
              return (
                <path
                  key={year}
                  d={`M${x0} ${bottom}v${-(height - 4 - inset)}q0 -4 4 -4h${w - 8}q4 0 4 4v${height - 4 - inset}z`}
                  fill={provisional ? `url(#${hatch})` : ACCENT}
                  stroke={provisional ? ACCENT : undefined}
                  strokeWidth={provisional ? 1.5 : undefined}
                >
                  <title>{`${yearLabel(year)} : ${formatNumber(count(year))} adjudications`}</title>
                </path>
              );
            })}
            {labelled.map((year) => (
              <Label key={year} bold x={x(year)} y={y(count(year)) - 6} textAnchor="middle">
                {formatNumber(count(year))}
              </Label>
            ))}
            <YearAxis x={x} y={bottom + 18} narrow={narrow} />
          </>
        ),
      };
    },
  };
}

function salesIndex(): ObservatoryChart {
  const { volumes_annee } = observatoryResults();
  const [first] = OBSERVATORY_YEARS;
  const last = PROVISIONAL_YEAR;
  const series = [
    { name: ["Ensemble", "des ventes"], key: "ensemble", color: CONTEXT },
    { name: ["Adjudications"], key: "adjudications", color: ACCENT },
  ] as const;
  const index = (key: (typeof series)[number]["key"], year: number) =>
    (volumes_annee[year][key] / volumes_annee[first][key]) * 100;
  const sameBase = (volumes_annee[last].dvfplus / volumes_annee[first].dvfplus) * 100;
  return {
    id: "indice-ventes",
    title: "De 2014 à 2023, l’ensemble des ventes a augmenté, les adjudications ont reculé",
    reading: `Nombre d’adjudications et nombre total de ventes de la même base, ramenés tous deux à 100 en ${first}. Point creux et trait interrompu : année provisoire.`,
    source: `${OBSERVATORY_SOURCES.volumes}. Les adjudications comptent les actes ajoutés en octobre 2026, pas l’ensemble des ventes : sans eux, leur indice serait de ${formatNumber(sameBase)} en ${last}. ${UNCOVERED}`,
    table: {
      headers: ["Année", "Adjudications (indice)", "Ensemble des ventes (indice)"],
      rows: OBSERVATORY_YEARS.map((year) => [
        yearLabel(year),
        formatNumber(index("adjudications", year)),
        formatNumber(index("ensemble", year)),
      ]),
    },
    draw(width) {
      const narrow = width < CHART_WIDTHS.wide;
      const left = 34;
      const right = width - 92;
      const top = 14;
      const bottom = 224;
      const x = (year: number) =>
        left + 12 + ((right - left - 12) * (year - first)) / (last - first);
      const y = (value: number) => bottom - ((value - 40) / 130) * (bottom - top);
      return {
        height: bottom + 40,
        marks: (
          <>
            {[50, 100, 150].map((tick) => (
              <Gridline key={tick} x1={left} x2={right} y={y(tick)} label={String(tick)} />
            ))}
            {series.map(({ name, key, color }) => {
              const point = (year: number) => `${x(year)} ${y(index(key, year))}`;
              const complete = OBSERVATORY_YEARS.filter((year) => year !== last);
              return (
                <g key={key}>
                  <g fill="none" stroke={color} strokeWidth={2.5} strokeLinecap="round">
                    <path d={`M${complete.map(point).join("L")}`} strokeLinejoin="round" />
                    <path d={`M${point(last - 1)}L${point(last)}`} strokeDasharray="1 5" />
                  </g>
                  {OBSERVATORY_YEARS.map((year) => (
                    <circle
                      key={year}
                      cx={x(year)}
                      cy={y(index(key, year))}
                      r={4}
                      fill={year === last ? SURFACE : color}
                      stroke={year === last ? color : SURFACE}
                      strokeWidth={2}
                    >
                      <title>{`${name.join(" ")}, ${yearLabel(year)} : ${formatNumber(index(key, year))}`}</title>
                    </circle>
                  ))}
                  <Label bold x={right + 10} y={y(index(key, last)) + 4}>
                    {formatNumber(index(key, last))}
                    {name.map((line) => (
                      <tspan key={line} x={right + 10} dy={14} fontWeight={500}>
                        {line}
                      </tspan>
                    ))}
                  </Label>
                </g>
              );
            })}
            <YearAxis x={x} y={bottom + 18} narrow={narrow} />
          </>
        ),
      };
    },
  };
}

function yearlyRatio(): ObservatoryChart {
  const { rapport_commune } = observatoryResults();
  const medians = OBSERVATORY_YEARS.map((year) => rapport_commune[year].quartiles[1]);
  return {
    id: "rapport-annee",
    title: `De 2014 à 2024, le prix adjugé médian reste entre ${share(Math.min(...medians))} et ${share(Math.max(...medians))} du prix de la commune`,
    reading:
      "Prix au m² d’un logement adjugé rapporté au prix médian au m² de sa commune, hors frais. Point : la médiane. Barre claire : la moitié centrale des ventes. Point creux : année provisoire.",
    source: `${OBSERVATORY_SOURCES.communePrices}. Adjudications d’un seul logement. ${UNCOVERED}`,
    table: {
      headers: ["Année", "Logements comparés", "1er quartile", "Médiane", "3e quartile"],
      rows: OBSERVATORY_YEARS.map((year) => {
        const { comparees, quartiles } = rapport_commune[year];
        return [yearLabel(year), formatNumber(comparees), ...quartiles.map(share)];
      }),
    },
    draw(width) {
      const narrow = width < CHART_WIDTHS.wide;
      const left = 44;
      const top = 24;
      const bottom = 244;
      // La marge de droite laisse sa place à « (provisoire) ».
      const slot = (width - left - 8) / OBSERVATORY_YEARS.length;
      const x = (year: number) => left + slot * (year - OBSERVATORY_YEARS[0] + 0.5);
      const y = (value: number) => bottom - value * (bottom - top);
      const lowest = OBSERVATORY_YEARS[medians.indexOf(Math.min(...medians))];
      const highest = OBSERVATORY_YEARS[medians.indexOf(Math.max(...medians))];
      return {
        height: bottom + 40,
        marks: (
          <>
            {[0, 0.25, 0.5, 0.75].map((tick) => (
              <Gridline key={tick} x1={left} x2={width} y={y(tick)} label={share(tick)} />
            ))}
            <Reference x1={left} x2={width} y1={y(1)} y2={y(1)} />
            <Label soft x={left - 6} y={y(1) + 4} textAnchor="end">
              {share(1)}
            </Label>
            <Label soft x={width} y={y(1) - 7} textAnchor="end">
              Prix médian de la commune
            </Label>
            {OBSERVATORY_YEARS.map((year) => {
              const [q1, median, q3] = rapport_commune[year].quartiles;
              const provisional = year === PROVISIONAL_YEAR;
              return (
                <g key={year}>
                  <title>{`${yearLabel(year)} : médiane ${share(median)}, moitié centrale de ${share(q1)} à ${share(q3)}`}</title>
                  <rect
                    x={x(year) - 7}
                    y={y(q3)}
                    width={14}
                    height={y(q1) - y(q3)}
                    rx={4}
                    fill={CONTEXT}
                    fillOpacity={0.45}
                  />
                  <circle
                    cx={x(year)}
                    cy={y(median)}
                    r={5}
                    fill={provisional ? SURFACE : ACCENT}
                    stroke={provisional ? ACCENT : SURFACE}
                    strokeWidth={2}
                  />
                </g>
              );
            })}
            {[lowest, highest, PROVISIONAL_YEAR].map((year) => (
              <Label
                key={year}
                bold
                x={x(year)}
                y={y(rapport_commune[year].quartiles[0]) + 15}
                textAnchor="middle"
              >
                {share(rapport_commune[year].quartiles[1])}
              </Label>
            ))}
            <YearAxis x={x} y={bottom + 18} narrow={narrow} />
          </>
        ),
      };
    },
  };
}

/** Trait de repère (prix local, évolution nationale) : interrompu, jamais dans la couleur d'une série. */
function Reference(props: React.SVGProps<SVGLineElement>) {
  return <line stroke={SOFT} strokeWidth={1.5} strokeDasharray="6 4" {...props} />;
}

function priceLevels(): ObservatoryChart {
  const { niveau_prix } = observatoryResults().rapport_voisins;
  const cases = niveau_prix.reduce((sum, level) => sum + level.n, 0);
  const levels = niveau_prix.map(({ de, a, n, quartiles, ic }) => ({
    name:
      a == null
        ? `${formatPrice(de)} ou plus`
        : de === 0
          ? `Moins de ${formatPrice(a)}`
          : `De ${formatNumber(de)} à ${formatPrice(a)}`,
    n,
    median: quartiles[1],
    interval: ic,
  }));
  return {
    id: "rapport-niveau-prix",
    title: "Plus le quartier est cher, plus le prix adjugé se rapproche du prix local",
    reading:
      "Prix au m² d’un logement adjugé rapporté à celui des ventes ordinaires à moins d’un kilomètre, en médiane, hors frais, selon le prix au m² de ces ventes voisines. De 2021 à 2024, 2024 provisoire.",
    source: `${OBSERVATORY_SOURCES.nearbyPrices} : ${formatNumber(cases)} adjudications d’un seul logement, 2021-2024. ${UNCOVERED}`,
    table: {
      headers: ["Prix local au m²", "Logements comparés", "Médiane", "Intervalle à 95 %"],
      rows: levels.map(({ name, n, median, interval }) => [
        name,
        formatNumber(n),
        share(median),
        `${share(interval[0])} à ${share(interval[1])}`,
      ]),
    },
    draw(width) {
      const narrow = width < CHART_WIDTHS.wide;
      const left = narrow ? 0 : 150;
      const right = width - 16;
      const top = 30;
      const row = narrow ? 48 : 38;
      const x = (value: number) => left + value * (right - left);
      const bottom = top + row * levels.length;
      return {
        height: bottom + 24,
        marks: (
          <>
            {[0.25, 0.5, 0.75].map((tick) => (
              <line key={tick} x1={x(tick)} x2={x(tick)} y1={top} y2={bottom} stroke={GRID} />
            ))}
            <Reference x1={x(1)} x2={x(1)} y1={top - 6} y2={bottom} />
            <Label soft x={right + 16} y={top - 14} textAnchor="end">
              Prix des ventes voisines
            </Label>
            {levels.map(({ name, median }, index) => {
              const y = top + row * index + (narrow ? 22 : 8);
              const end = x(median);
              return (
                <g key={name}>
                  <title>{`${name} le m² : ${share(median)} du prix local`}</title>
                  <path d={`M${left} ${y}H${end - 4}q4 0 4 4v14q0 4 -4 4H${left}z`} fill={ACCENT} />
                  <Label
                    x={narrow ? 0 : left - 10}
                    y={narrow ? y - 6 : y + 15}
                    textAnchor={narrow ? "start" : "end"}
                  >
                    {name}
                  </Label>
                  <Label bold x={end + 7} y={y + 15}>
                    {share(median)}
                  </Label>
                </g>
              );
            })}
            <line x1={left} x2={left} y1={top} y2={bottom} stroke={SOFT} />
            {[0, 0.25, 0.5, 0.75, 1].map((tick) => (
              <Label
                key={tick}
                soft
                x={x(tick)}
                y={bottom + 18}
                textAnchor={tick === 0 ? "start" : "middle"}
              >
                {share(tick)}
              </Label>
            ))}
          </>
        ),
      };
    },
  };
}

function departmentChanges(): ObservatoryChart {
  const trends = departmentTrends();
  const confirmed = trends.filter(isDeclineConfirmed).length;
  const national = observatoryResults().evolutions["2014_15-2023_24"].pct;
  const average = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
  return {
    id: "evolution-departements",
    title: `Une baisse confirmée dans ${confirmed} départements sur ${trends.length} ; à Paris et en Essonne, elle n’est pas établie`,
    reading:
      "Évolution du nombre annuel d’adjudications, de 2014-2015 à 2023-2024 (2024 provisoire), et intervalle à 95 %. Point plein : baisse confirmée par nos deux calculs. Point creux : évolution non confirmée. Les départements d’au moins 100 ventes dans chaque période, rangés par nombre récent de ventes, pas par ampleur du recul.",
    source: CENSUS_SOURCE,
    table: {
      headers: [
        "Département",
        "Par an, 2014-2015",
        "Par an, 2023-2024",
        "Évolution",
        "Intervalle à 95 %",
      ],
      rows: trends.map((trend) => [
        trend.department.name,
        average.format(trend.firstAverage),
        average.format(trend.lastAverage),
        formatChange(trend.change),
        `${formatChange(trend.changeLow)} à ${formatChange(trend.changeHigh)}`,
      ]),
    },
    draw(width) {
      const narrow = width < CHART_WIDTHS.wide;
      const left = narrow ? 118 : 150;
      const right = width - 48;
      const top = 30;
      const row = 21;
      const bottom = top + row * trends.length;
      const x = (value: number) => left + ((value + 70) / 105) * (right - left);
      return {
        height: bottom + 24,
        marks: (
          <>
            {[-60, -40, -20, 20].map((tick) => (
              <line key={tick} x1={x(tick)} x2={x(tick)} y1={top} y2={bottom} stroke={GRID} />
            ))}
            <line x1={x(0)} x2={x(0)} y1={top} y2={bottom} stroke={SOFT} />
            <Reference x1={x(national)} x2={x(national)} y1={top - 6} y2={bottom} />
            <Label soft x={x(national)} y={top - 14} textAnchor="middle">
              {`France : ${formatChange(national)}`}
            </Label>
            {trends.map((trend, index) => {
              const y = top + row * (index + 0.5);
              const sure = isDeclineConfirmed(trend);
              return (
                <g key={trend.department.code}>
                  <title>{`${trend.department.name} : ${formatChange(trend.change)} (de ${formatChange(trend.changeLow)} à ${formatChange(trend.changeHigh)})`}</title>
                  <Label x={left - 8} y={y + 4} textAnchor="end">
                    {trend.department.name}
                  </Label>
                  <line
                    x1={x(trend.changeLow)}
                    x2={x(trend.changeHigh)}
                    y1={y}
                    y2={y}
                    stroke={CONTEXT}
                    strokeWidth={3}
                    strokeLinecap="round"
                  />
                  <circle
                    cx={x(trend.change)}
                    cy={y}
                    r={5}
                    fill={sure ? ACCENT : SURFACE}
                    stroke={sure ? SURFACE : ACCENT}
                    strokeWidth={2}
                  />
                  <Label bold={sure} soft={!sure} x={width} y={y + 4} textAnchor="end">
                    {formatChange(trend.change)}
                  </Label>
                </g>
              );
            })}
            {(narrow ? [-40, 0] : [-60, -40, -20, 0, 20]).map((tick) => (
              <Label key={tick} soft x={x(tick)} y={bottom + 18} textAnchor="middle">
                {formatChange(tick)}
              </Label>
            ))}
          </>
        ),
      };
    },
  };
}

/** Les graphiques, dans l'ordre de l'étude. */
export function observatoryCharts(): ObservatoryChart[] {
  return [volumes(), salesIndex(), yearlyRatio(), priceLevels(), departmentChanges()].map(
    (chart) => ({
      ...chart,
      title: typeset(chart.title),
      reading: typeset(chart.reading),
      source: typeset(chart.source),
    }),
  );
}
