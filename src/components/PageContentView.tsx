import Link from "next/link";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { MethodSection as Section } from "@/components/MethodSection";
import { Card, PageShell } from "@/components/ui/primitives";
import { formatDate } from "@/lib/format/dates";
import { SOURCES_BLOCK_ID, type PageContent } from "@/lib/page-content";

const LINK_CLASS = "font-semibold text-gold-text underline";

/**
 * Page éditoriale de `src/content/pages/` (composant serveur, lisible sans JavaScript) : en-tête,
 * date de mise à jour, introduction, puis les entrées datées, les sections et les sources que le
 * fichier contient.
 */
export function PageContentView({ content, eyebrow }: { content: PageContent; eyebrow: string }) {
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: content.title, path: content.path }]} />
      <PageShell
        eyebrow={eyebrow}
        title={content.title}
        description={content.description}
        width="narrow"
      >
        <p className="mb-5 text-sm text-ink-soft">
          Mis à jour le <time dateTime={content.updatedAt}>{formatDate(content.updatedAt)}</time>
        </p>
        <div className="mb-6 space-y-3 leading-relaxed text-ink-soft">
          {content.intro.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </div>

        <div className="grid gap-5">
          {content.entries && (
            <ol className="grid gap-4">
              {content.entries.map((entry) => (
                <li key={`${entry.date} ${entry.title}`}>
                  <Card as="article">
                    <p className="text-sm text-ink-soft">
                      <time dateTime={entry.date}>{formatDate(entry.date)}</time>
                    </p>
                    <h2 className="mt-1 font-display text-xl font-semibold">
                      {entry.href ? (
                        <Link href={entry.href} className="underline hover:text-gold-text">
                          {entry.title}
                        </Link>
                      ) : (
                        entry.title
                      )}
                    </h2>
                    <p className="mt-2 leading-relaxed text-ink-soft">{entry.text}</p>
                  </Card>
                </li>
              ))}
            </ol>
          )}

          {content.sections?.map((section) => (
            <Section key={section.id} id={section.id} title={section.title}>
              {section.paragraphs.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
              {section.bullets && (
                <ul className="list-disc space-y-2 pl-5">
                  {section.bullets.map((bullet) => (
                    <li key={bullet}>{bullet}</li>
                  ))}
                </ul>
              )}
              {section.links && (
                <ul className="space-y-1">
                  {section.links.map((link) => (
                    <li key={link.href}>
                      <Link href={link.href} className={LINK_CLASS}>
                        {link.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          ))}

          {content.sources && (
            <Card as="section" aria-labelledby={SOURCES_BLOCK_ID} className="bg-surface-muted">
              <h2 id={SOURCES_BLOCK_ID} className="font-display text-2xl font-semibold">
                Sources et repères utiles
              </h2>
              <ul className="mt-3 list-disc space-y-1 pl-5 text-ink-soft">
                {content.sources.map((source) => (
                  <li key={source.url}>
                    <Link href={source.url} className={LINK_CLASS}>
                      {source.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </PageShell>
    </>
  );
}
