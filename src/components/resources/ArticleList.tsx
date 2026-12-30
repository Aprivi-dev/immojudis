import Link from "next/link";
import { keepPunctuation } from "@/lib/format/typography";
import type { ResourceSummary } from "@/lib/resource-articles";

/** Des articles en lignes : titre, sujet et durée de lecture. */
export function ArticleList({ articles }: { articles: readonly ResourceSummary[] }) {
  return (
    <ol className="divide-y divide-rule border-y border-rule">
      {articles.map((article) => (
        <li key={article.slug}>
          {/* Pas d'aria-labelledby : le nom du lien est son contenu, jamais le titre seul. */}
          <Link
            href={article.href}
            className="group -mx-(--page-gutter) grid gap-x-14 gap-y-2 px-(--page-gutter) py-5 hover:bg-surface focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-gold-soft md:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)] lg:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)_9rem]"
          >
            <div>
              <h3 className="title-row underline decoration-rule decoration-1 underline-offset-[0.18em] group-hover:decoration-current">
                {keepPunctuation(article.title)}
              </h3>
              <p className="mt-2 text-sm text-ink-soft">{article.category}</p>
            </div>
            <p className="text-note leading-relaxed text-ink-soft">
              {keepPunctuation(article.description)}
            </p>
            <p className="text-note text-ink-soft tabular-nums md:col-start-2 lg:col-start-auto lg:text-right">
              {article.readingMinutes} min de lecture
            </p>
            <span className="sr-only">Lire l’article</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}
