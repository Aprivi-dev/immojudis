import Link from "next/link";
import { PointStrip } from "@/components/PointStrip";
import { keepPunctuation } from "@/lib/format/typography";
import type { ResourceSummary } from "@/lib/resource-articles";

/** Un point par minute de lecture, dix par rangée. */
const MINUTES_GRID = { size: 9, gap: 5 };
const MINUTES_PER_ROW = 10;

/** Des articles en lignes : titre, sujet et durée de lecture en points. */
export function ArticleList({ articles }: { articles: readonly ResourceSummary[] }) {
  return (
    <>
      <ol className="divide-y divide-rule border-y border-rule">
        {articles.map((article) => (
          <li key={article.slug}>
            {/* Pas d'aria-labelledby : le nom du lien est son contenu, jamais le titre seul. */}
            <Link
              href={article.href}
              className="group -mx-(--page-gutter) grid gap-x-14 gap-y-3 px-(--page-gutter) py-7 hover:bg-surface focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-gold-soft md:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)] lg:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)_9rem]"
            >
              <div>
                <h3 className="title-row">{keepPunctuation(article.title)}</h3>
                <p className="mt-2 text-sm text-ink-soft">{article.category}</p>
              </div>
              <p className="text-note leading-relaxed text-ink-soft">
                {keepPunctuation(article.description)}
              </p>
              <div className="max-lg:col-start-1 max-lg:row-start-2 max-md:row-start-auto">
                <p className="mb-2.5 text-sm font-semibold tabular-nums">
                  {article.readingMinutes} min de lecture
                </p>
                <MinutePoints minutes={article.readingMinutes} />
              </div>
              <span className="sr-only">Lire l’article</span>
            </Link>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-caption text-ink-soft">Un point vaut une minute de lecture.</p>
    </>
  );
}

function MinutePoints({ minutes }: { minutes: number }) {
  const rows = Math.ceil(minutes / MINUTES_PER_ROW);
  return (
    <div aria-hidden className="grid gap-[5px]">
      {Array.from({ length: rows }, (_, row) => (
        <PointStrip
          key={row}
          segments={[{ points: Math.min(MINUTES_PER_ROW, minutes - row * MINUTES_PER_ROW) }]}
          grid={{ rows: 1, ...MINUTES_GRID }}
        />
      ))}
    </div>
  );
}
