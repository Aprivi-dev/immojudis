import type { ReactNode } from "react";
import type { ObservatoryChart } from "@/components/observatory/observatory-charts";
import { OBSERVATORY_EDITION } from "@/lib/observatory";

const LINE = 16;

/** Coupe un texte en lignes : SVG ne le fait pas. `size` : corps du texte ; 0,5 em par signe en moyenne, 0,54 en gras. */
function wrap(text: string, width: number, size: number, ratio = 0.5): string[] {
  const max = Math.floor(width / (size * ratio));
  const lines = [""];
  for (const word of text.split(" ")) {
    const last = lines[lines.length - 1];
    if (last && last.length + 1 + word.length > max) lines.push(word);
    else lines[lines.length - 1] = last ? `${last} ${word}` : word;
  }
  return lines;
}

function Lines({
  text,
  y,
  size,
  leading,
  ...props
}: {
  text: readonly string[];
  y: number;
  size: number;
  leading: number;
} & React.SVGProps<SVGTextElement>) {
  return (
    <text fontSize={size} {...props}>
      {text.map((line, index) => (
        <tspan key={line} x={0} y={y + index * leading}>
          {/* L'espace sépare deux lignes quand on copie le texte. */}
          {`${line} `}
        </tspan>
      ))}
    </text>
  );
}

/**
 * Un graphique et sa source, écrite dans l'image. `standalone` y ajoute le titre, le mode de lecture et
 * l'adresse de la page : c'est l'image à télécharger, qui circule seule.
 */
export function ObservatoryChartSvg({
  chart,
  width,
  standalone,
  className,
}: {
  chart: ObservatoryChart;
  width: number;
  standalone?: { address: string; style: ReactNode };
  className?: string;
}) {
  const drawing = chart.draw(width);
  const title = standalone ? wrap(chart.title, width, 20, 0.54) : [];
  const reading = standalone ? wrap(chart.reading, width, 13) : [];
  const top = standalone ? title.length * 26 + reading.length * 18 + 22 : 0;
  const source = [
    ...wrap(`Source\u00a0: ${chart.source}`, width, 12),
    `Calculs ${OBSERVATORY_EDITION.publisher}, ${OBSERVATORY_EDITION.label}.`,
    ...(standalone ? [`${standalone.address} · ${OBSERVATORY_EDITION.licence.name}`] : []),
  ];
  const sourceTop = top + drawing.height + 24;
  const height = sourceTop + (source.length - 1) * LINE + 4;
  const margin = standalone ? 28 : 0;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`${-margin} ${-margin} ${width + 2 * margin} ${height + 2 * margin}`}
      role="img"
      aria-label={`${chart.title}. ${chart.reading}`}
      fontFamily="var(--font-sans)"
      className={className}
    >
      {standalone ? (
        <>
          {standalone.style}
          <rect
            x={-margin}
            y={-margin}
            width={width + 2 * margin}
            height={height + 2 * margin}
            fill="var(--surface)"
          />
          <Lines
            text={title}
            y={18}
            size={20}
            leading={26}
            fontWeight={700}
            fill="var(--foreground)"
          />
          <Lines
            text={reading}
            y={title.length * 26 + 14}
            size={13}
            leading={18}
            fontWeight={500}
            fill="var(--ink-soft)"
          />
        </>
      ) : null}
      <g transform={standalone ? `translate(0 ${top})` : undefined}>{drawing.marks}</g>
      <Lines
        text={source}
        y={sourceTop}
        size={12}
        leading={LINE}
        fontWeight={500}
        fill="var(--ink-soft)"
      />
    </svg>
  );
}
