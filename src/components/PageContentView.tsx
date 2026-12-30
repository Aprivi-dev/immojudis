import Link from "next/link";
import { PageHeader } from "@/components/PageShell";
import { Breadcrumb } from "@/components/Breadcrumb";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import {
  readingContents,
  ReadingLayout,
  ReadingLinks,
  ReadingSection,
} from "@/components/reading/ReadingLayout";
import { formatDate } from "@/lib/format/dates";
import { keepPunctuation } from "@/lib/format/typography";
import { SOURCES_BLOCK_ID, type PageContent } from "@/lib/page-content";

const SOURCES_TITLE = "Sources et repères utiles";

/**
 * Page éditoriale de `src/content/pages/` (composant serveur, lisible sans JavaScript) : en-tête,
 * date de mise à jour, introduction, puis les entrées datées, les sections et les sources que le
 * fichier contient.
 */
export function PageContentView({ content }: { content: PageContent }) {
  const contents = readingContents([
    ...(content.sections ?? []),
    ...(content.sources ? [{ id: SOURCES_BLOCK_ID, title: SOURCES_TITLE }] : []),
  ]);
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: content.title, path: content.path }]} />
      <main id="contenu">
        <PageHeader
          breadcrumb={<Breadcrumb current={content.title} />}
          title={content.title}
          description={content.description}
          meta={
            <>
              Mis à jour le{" "}
              <time dateTime={content.updatedAt}>{formatDate(content.updatedAt)}</time>
            </>
          }
        />
        {content.entries ? <Journal intro={content.intro} entries={content.entries} /> : null}
        {contents.items.length > 0 ? (
          <ReadingLayout contents={contents}>
            {content.entries
              ? null
              : content.intro.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
            {content.sections?.map((section) => (
              <ReadingSection key={section.id} id={section.id} title={section.title}>
                {section.paragraphs.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
                {section.bullets && (
                  <ul>
                    {section.bullets.map((bullet) => (
                      <li key={bullet}>{bullet}</li>
                    ))}
                  </ul>
                )}
                {section.links && <ReadingLinks links={section.links} />}
              </ReadingSection>
            ))}
            {content.sources && (
              <ReadingSection id={SOURCES_BLOCK_ID} title={SOURCES_TITLE}>
                <ReadingLinks
                  links={content.sources.map(({ url, label }) => ({ href: url, label }))}
                />
              </ReadingSection>
            )}
          </ReadingLayout>
        ) : null}
      </main>
    </>
  );
}

/** Des nouvelles datées, une par ligne : la date, le titre, le texte. */
function Journal({
  intro,
  entries,
}: {
  intro: readonly string[];
  entries: NonNullable<PageContent["entries"]>;
}) {
  return (
    <div className="px-(--page-gutter) pb-16 lg:pb-26">
      <div className="mb-12 max-w-[68ch] space-y-4 leading-relaxed text-ink-soft lg:mb-16">
        {intro.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </div>
      <ol className="divide-y divide-rule border-y border-rule">
        {entries.map((entry) => (
          <li key={`${entry.date} ${entry.title}`}>
            <article className="grid gap-x-14 gap-y-3 py-7 lg:grid-cols-[13rem_minmax(0,1fr)_minmax(0,1.15fr)] lg:py-9">
              <p className="text-note text-ink-soft lg:pt-1.5">
                <time dateTime={entry.date}>{formatDate(entry.date)}</time>
              </p>
              <h2 className="title-row">
                {entry.href ? (
                  <Link
                    href={entry.href}
                    className="underline decoration-1 underline-offset-[0.18em] hover:decoration-2"
                  >
                    {keepPunctuation(entry.title)}
                  </Link>
                ) : (
                  keepPunctuation(entry.title)
                )}
              </h2>
              <p className="max-w-[62ch] leading-relaxed">{entry.text}</p>
            </article>
          </li>
        ))}
      </ol>
    </div>
  );
}
