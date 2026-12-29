import { Fragment, type ReactNode } from "react";
import { CopyCitationButton } from "@/components/observatory/CopyCitationButton";
import { ObservatoryChartSvg } from "@/components/observatory/ObservatoryChartSvg";
import {
  CHART_WIDTHS,
  type ObservatoryChart,
  observatoryCharts,
} from "@/components/observatory/observatory-charts";
import { observatoryTable } from "@/components/observatory/observatory-tables";
import { Card, buttonClasses } from "@/components/ui/primitives";
import { typeset } from "@/lib/french-typesetting";
import {
  OBSERVATORY_DATA_PATH,
  OBSERVATORY_EDITION,
  OBSERVATORY_PDF_PATH,
  OBSERVATORY_PREVIOUS_EDITION,
  observatoryChartPath,
} from "@/lib/observatory";
import {
  type Block,
  type Inline,
  inlineText,
  type Study,
  type StudySection,
} from "@/lib/observatory-study.server";
import styles from "./ObservatoryStudy.module.css";

const LINK = "font-semibold text-gold-text underline";

function InlineContent({ content }: { content: readonly Inline[] }): ReactNode {
  return content.map((part, index) => {
    switch (part.kind) {
      case "strong":
        return (
          <strong key={index} className="font-semibold text-foreground">
            <InlineContent content={part.children} />
          </strong>
        );
      case "work":
        return (
          <cite key={index} className="not-italic">
            <InlineContent content={part.children} />
          </cite>
        );
      case "code":
        return <code key={index}>{part.text}</code>;
      case "link":
        return (
          <a key={index} href={part.href} className={LINK}>
            <InlineContent content={part.children} />
          </a>
        );
      case "note":
        return (
          <sup key={index}>
            <a href={`#note-${part.id}`} className={LINK} aria-label={`Note ${part.id}`}>
              {part.id}
            </a>
          </sup>
        );
      case "figure":
        // Un nombre et son unité ne se coupent pas en fin de ligne.
        return (
          <span key={index} className="whitespace-nowrap">
            {part.text}
          </span>
        );
      default:
        return <Fragment key={index}>{part.text}</Fragment>;
    }
  });
}

/** Un nombre et son unité ne se séparent pas dans une colonne étroite. */
const cell = (content: ReactNode) => (typeof content === "string" ? typeset(content) : content);

function DataTable({
  caption,
  headers,
  rows,
}: {
  caption: string;
  headers: readonly ReactNode[];
  rows: ReadonlyArray<readonly ReactNode[]>;
}) {
  return (
    <div role="region" aria-label={caption} tabIndex={0} className={styles.tableRegion}>
      <table>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {headers.map((header, index) => (
              <th key={index} scope="col">
                {cell(header)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, ...cells], row) => (
            <tr key={row}>
              <th scope="row">{cell(name)}</th>
              {cells.map((content, index) => (
                <td key={index}>{cell(content)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ChartFigure({ chart }: { chart: ObservatoryChart }) {
  return (
    <figure id={`graphique-${chart.id}`} className={styles.figure}>
      <figcaption>
        <p className={styles.figureTitle}>{chart.title}</p>
        <p className={styles.figureReading}>{chart.reading}</p>
      </figcaption>
      <ObservatoryChartSvg chart={chart} width={CHART_WIDTHS.wide} className={styles.wideChart} />
      <ObservatoryChartSvg
        chart={chart}
        width={CHART_WIDTHS.narrow}
        className={styles.narrowChart}
      />
      <div className={styles.figureTools}>
        <details>
          <summary>Voir les valeurs</summary>
          <DataTable caption={chart.title} {...chart.table} />
        </details>
        <p>
          Télécharger ce graphique :{" "}
          {(["png", "svg"] as const).map((format, index) => (
            <Fragment key={format}>
              {index > 0 ? ", " : null}
              <a href={observatoryChartPath(chart.id, format)} download className={LINK}>
                {format.toUpperCase()}
              </a>
            </Fragment>
          ))}
        </p>
      </div>
    </figure>
  );
}

function StudyTableFigure({ id }: { id: string }) {
  const { caption, source, folded, headers, rows } = observatoryTable(id);
  const table = <DataTable caption={caption} headers={headers} rows={rows} />;
  return (
    <figure id={`tableau-${id}`} className={folded ? styles.longFigure : styles.figure}>
      <figcaption className={styles.figureTitle}>{caption}</figcaption>
      {folded ? (
        <details>
          <summary>Voir le tableau ({rows.length} lignes)</summary>
          {table}
        </details>
      ) : (
        table
      )}
      <p className={styles.figureReading}>
        {typeset(`Source : ${source} Calculs ${OBSERVATORY_EDITION.signature}.`)}
      </p>
    </figure>
  );
}

function Downloads({ charts }: { charts: readonly ObservatoryChart[] }) {
  return (
    <ul className={styles.screenOnly}>
      <li>
        <a href={OBSERVATORY_PDF_PATH} className={LINK}>
          L’étude complète (PDF)
        </a>
      </li>
      <li>
        <a href={OBSERVATORY_DATA_PATH} className={LINK}>
          Les données et le programme (ZIP)
        </a>
      </li>
      {charts.map((chart) => (
        <li key={chart.id}>
          {typeset(`Graphique « ${chart.title} » : `)}
          <a href={observatoryChartPath(chart.id, "png")} download className={LINK}>
            PNG
          </a>
          ,{" "}
          <a href={observatoryChartPath(chart.id, "svg")} download className={LINK}>
            SVG
          </a>
        </li>
      ))}
    </ul>
  );
}

function PreviousEdition() {
  const { label, status, pdfPath, dataPath } = OBSERVATORY_PREVIOUS_EDITION;
  return (
    <p>
      Édition de {label}, {status} :{" "}
      <a href={pdfPath} rel="nofollow" className={LINK}>
        étude (PDF)
      </a>
      ,{" "}
      <a href={dataPath} rel="nofollow" className={LINK}>
        données (ZIP)
      </a>
      . Ne reprenez plus ses chiffres.
    </p>
  );
}

function StudyBlock({ block, charts }: { block: Block; charts: readonly ObservatoryChart[] }) {
  switch (block.kind) {
    case "subheading":
      return (
        <h3 id={block.id}>
          <InlineContent content={block.content} />
        </h3>
      );
    case "paragraph":
      return (
        <p className="whitespace-pre-line">
          <InlineContent content={block.content} />
        </p>
      );
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return (
        <List>
          {block.items.map((item, index) => (
            <li key={index}>
              <InlineContent content={item} />
            </li>
          ))}
        </List>
      );
    }
    case "quote":
      return (
        <blockquote className={styles.quote}>
          {block.paragraphs.map((paragraph, index) => (
            <p key={index}>
              <InlineContent content={paragraph} />
            </p>
          ))}
          {block.copyable ? (
            <CopyCitationButton
              text={block.paragraphs.map(inlineText).join("\n\n")}
              className={`${buttonClasses({ size: "sm" })} ${styles.screenOnly}`}
            />
          ) : null}
        </blockquote>
      );
    case "table":
      return (
        <DataTable
          caption={block.headers.map(inlineText).join(", ")}
          headers={block.headers.map((cell, index) => (
            <InlineContent key={index} content={cell} />
          ))}
          rows={block.rows.map((cells) =>
            cells.map((cell, index) => <InlineContent key={index} content={cell} />),
          )}
        />
      );
    case "graphique": {
      const chart = charts.find(({ id }) => id === block.id);
      if (!chart) throw new Error(`etude.md : graphique inconnu « ${block.id} »`);
      return <ChartFigure chart={chart} />;
    }
    case "tableau":
      return <StudyTableFigure id={block.id} />;
    case "bloc":
      if (block.id === "telechargements") return <Downloads charts={charts} />;
      if (block.id === "edition-precedente") return <PreviousEdition />;
      throw new Error(`etude.md : bloc inconnu « ${block.id} »`);
  }
}

function Section({
  section,
  charts,
  className,
}: {
  section: StudySection;
  charts: readonly ObservatoryChart[];
  className?: string;
}) {
  return (
    <Card as="section" aria-labelledby={section.id} className={className}>
      <h2 id={section.id}>{section.title}</h2>
      {section.blocks.map((block, index) => (
        <StudyBlock key={index} block={block} charts={charts} />
      ))}
    </Card>
  );
}

/** L'étude : son résumé, son sommaire, ses parties et ses notes. Le PDF est l'impression de cette page. */
export function ObservatoryStudy({ study }: { study: Study }) {
  const charts = observatoryCharts();
  const [summary, ...parts] = study.sections;
  return (
    <article className={styles.study}>
      <Section section={summary} charts={charts} className={styles.summary} />
      <Card as="nav" aria-labelledby="sommaire" className={styles.contents}>
        <h2 id="sommaire">Sommaire</h2>
        <ul>
          {parts.map(({ id, title }) => (
            <li key={id}>
              <a href={`#${id}`}>{title}</a>
            </li>
          ))}
        </ul>
      </Card>
      {parts.map((section) => (
        <Section key={section.id} section={section} charts={charts} />
      ))}
      <Card as="section" aria-labelledby="notes" className={styles.notes}>
        <h2 id="notes">Notes</h2>
        <ol>
          {study.notes.map(({ id, content }) => (
            <li key={id} id={`note-${id}`}>
              <InlineContent content={content} />
            </li>
          ))}
        </ol>
      </Card>
    </article>
  );
}
