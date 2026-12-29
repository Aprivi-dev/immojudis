import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/PageShell";
import { Breadcrumb } from "@/components/Breadcrumb";
import { ReadingAnswer, ReadingLayout } from "@/components/reading/ReadingLayout";
import { ArticleList } from "@/components/resources/ArticleList";
import { ArticleTable } from "@/components/resources/ArticleTable";
import { ResourcesNextStep } from "@/components/resources/ResourcesNextStep";
import { formatDate } from "@/lib/format/dates";
import { keepPunctuation } from "@/lib/format/typography";
import {
  RESOURCE_ARTICLES,
  type ResourceLink,
  getResourceArticle,
  resourceDocumentDescription,
  resourceDocumentTitle,
  resourceLastModified,
} from "@/lib/resource-articles";
import { RELATED_ARTICLES_SHOWN, relatedResources } from "@/lib/resource-related";
import { siteLogoUrl } from "@/lib/seo";
import { siteOrigin } from "@/lib/site-url";
import { jsonLdString } from "@/lib/json-ld";

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return RESOURCE_ARTICLES.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const article = getResourceArticle(slug);
  if (!article) notFound();

  // `seoTitle` (when the editor set one) is the title of the tab, of the search result and of the
  // shares; the h1 of the page keeps `title`.
  const title = resourceDocumentTitle(article);
  // Same for the description: `seoDescription` (158 characters at most) when the editor set one.
  const description = resourceDocumentDescription(article);
  return {
    title,
    description,
    alternates: { canonical: article.href },
    openGraph: {
      type: "article",
      title,
      description,
      url: article.href,
      publishedTime: article.publishedAt,
      ...(article.updatedAt ? { modifiedTime: article.updatedAt } : {}),
      authors: ["Immojudis"],
      images: [{ url: article.image }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [article.image],
    },
  };
}

/** Liens vers d'autres pages du site, sous l'introduction ou sous une section. */
function InternalLinks({ links }: { links?: ResourceLink[] }) {
  if (!links?.length) return null;
  return (
    <p>
      {links.map((link, index) => (
        <span key={link.href}>
          {index > 0 ? " · " : ""}
          <Link href={link.href}>{link.label}</Link>
        </span>
      ))}
    </p>
  );
}

export default async function Page({ params }: Props) {
  const { slug } = await params;
  const article = getResourceArticle(slug);
  if (!article) notFound();

  const origin = siteOrigin();
  const structuredData = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BlogPosting",
        headline: article.title,
        description: article.description,
        datePublished: article.publishedAt,
        dateModified: resourceLastModified(article),
        // Même `@id` que l'`Organization` de l'accueil et de la page « À propos » (`seo.ts`) : un
        // moteur ou un assistant rattache l'article à la même entité, pas à un homonyme.
        author: {
          "@type": "Organization",
          "@id": `${origin}/#organisation`,
          name: "Immojudis",
          url: origin,
        },
        publisher: {
          "@type": "Organization",
          "@id": `${origin}/#organisation`,
          name: "Immojudis",
          url: origin,
          logo: { "@type": "ImageObject", url: siteLogoUrl(origin) },
        },
        image: `${origin}${article.image}`,
        mainEntityOfPage: `${origin}${article.href}`,
        inLanguage: "fr-FR",
        isPartOf: { "@id": `${origin}/#site` },
        articleSection: article.category,
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Accueil", item: origin },
          { "@type": "ListItem", position: 2, name: "Ressources", item: `${origin}/ressources` },
          {
            "@type": "ListItem",
            position: 3,
            name: article.title,
            item: `${origin}${article.href}`,
          },
        ],
      },
      // FAQPage : exactement les questions et réponses affichées dans la section « Questions
      // fréquentes » de la page (même tableau `faq`), jamais un texte propre au balisage.
      ...(article.faq && article.faq.length > 0
        ? [
            {
              "@type": "FAQPage",
              mainEntity: article.faq.map((item) => ({
                "@type": "Question",
                name: item.question,
                acceptedAnswer: { "@type": "Answer", text: item.answer },
              })),
            },
          ]
        : []),
    ],
  };
  // Sujets puis catégorie en commun ; l'ordre du registre départage (voir resource-related.ts).
  // Six articles : avec trois, six articles du blog n'étaient proposés par aucun autre.
  const related = relatedResources(slug, RELATED_ARTICLES_SHOWN);

  const contents = [
    ...article.sections.map((section) => ({ href: `#${section.id}`, label: section.title })),
    ...(article.faq?.length
      ? [{ href: "#questions-frequentes", label: "Questions fréquentes" }]
      : []),
  ];

  return (
    <main id="contenu" data-flush-footer>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLdString(structuredData),
        }}
      />
      <article>
        <PageHeader
          // Même fil que le JSON-LD (BreadcrumbList) : Accueil, Ressources, titre de l'article.
          breadcrumb={
            <Breadcrumb
              trail={[{ label: "Ressources", href: "/ressources" }]}
              current={article.title}
            />
          }
          title={article.title}
          description={article.description}
          meta={
            <>
              {article.category} · Le blog Immojudis
              <br />
              Par la rédaction Immojudis
              {article.publishedAt && (
                <>
                  {" "}
                  · <time dateTime={article.publishedAt}>{formatDate(article.publishedAt)}</time>
                </>
              )}
              {article.updatedAt && article.updatedAt !== article.publishedAt && (
                <>
                  {" "}
                  ·{" "}
                  <span>
                    Mis à jour le{" "}
                    <time dateTime={article.updatedAt}>{formatDate(article.updatedAt)}</time>
                  </span>
                </>
              )}{" "}
              · {article.readingMinutes} min de lecture
            </>
          }
        />
        {article.directAnswer ? (
          <ReadingAnswer title="La réponse en bref">{article.directAnswer}</ReadingAnswer>
        ) : (
          <hr className="mx-(--page-gutter) border-rule" />
        )}
        <ReadingLayout
          contents={{
            label: "Sommaire de l’article",
            title: "Dans cet article",
            items: contents,
          }}
        >
          {article.intro.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
          <InternalLinks links={article.introLinks} />
          <aside aria-labelledby="takeaways-title">
            <h2 id="takeaways-title">L’essentiel à retenir</h2>
            <ul className="mt-7 gap-0 divide-y divide-rule border-y border-rule *:py-3.5 *:before:top-[1.45em]">
              {article.takeaways.map((takeaway) => (
                <li key={takeaway}>{takeaway}</li>
              ))}
            </ul>
          </aside>
          {article.sections.map((section) => (
            <section key={section.id} id={section.id} className="scroll-mt-28">
              <h2>{keepPunctuation(section.title)}</h2>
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
              {section.table && <ArticleTable title={section.title} table={section.table} />}
              {section.callout && (
                <aside className="mt-10 max-w-[68ch] border-y border-rule py-6">
                  <h3 className="mt-0">{section.callout.title}</h3>
                  <p className="mt-2">{section.callout.text}</p>
                </aside>
              )}
              {section.glossary && (
                <dl>
                  {section.glossary.map((entry) => (
                    <div key={entry.term}>
                      <dt>{entry.term}</dt>
                      <dd>
                        {entry.definition}
                        {(entry.href || entry.source) && (
                          <span className="mt-1 block text-note">
                            {entry.href && (
                              <>
                                <Link href={entry.href}>Pour approfondir</Link>
                                {entry.source ? " · " : ""}
                              </>
                            )}
                            {entry.source && <>Source : {entry.source}</>}
                          </span>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              <InternalLinks links={section.links} />
            </section>
          ))}
          {article.faq && article.faq.length > 0 && (
            <section id="questions-frequentes" className="scroll-mt-28">
              <h2>Questions fréquentes</h2>
              <div className="mt-7 max-w-[68ch] border-b border-rule">
                {article.faq.map((item, index) => (
                  <details key={item.question} open={index === 0}>
                    <summary className="ruled-link">
                      <h3>{item.question}</h3>
                    </summary>
                    <p>{item.answer}</p>
                  </details>
                ))}
              </div>
            </section>
          )}
          <section aria-labelledby="sources-title">
            <h2 id="sources-title">Sources et repères utiles</h2>
            <p>
              Pour vérifier les règles applicables à votre dossier et approfondir cette lecture.
            </p>
            <ul>
              {article.sources.map((source) => (
                <li key={source.url}>
                  <a href={source.url} target="_blank" rel="noopener noreferrer">
                    {source.label} <span aria-hidden="true">↗</span>
                    <span className="sr-only"> (nouvel onglet)</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
          <p className="mt-10 text-note text-ink-soft">
            Ce guide donne des repères généraux. Les pièces de la vente et l’avis des professionnels
            qui vous accompagnent restent déterminants pour votre projet.
          </p>
        </ReadingLayout>
      </article>
      <section aria-labelledby="related-title" className="px-(--page-gutter) pb-20 lg:pb-26">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-x-14 gap-y-3">
          <h2 id="related-title" className="title-section">
            Approfondir votre projet.
          </h2>
          <p className="text-ink-soft">Pour poursuivre votre lecture</p>
        </div>
        <ArticleList articles={related} />
        <div className="mt-8 flex flex-wrap gap-x-8">
          <Link href="/ressources" className="text-action">
            ← Tous les articles
          </Link>
          <Link href="/contact" className="text-action">
            Nous contacter
          </Link>
        </div>
      </section>
      <ResourcesNextStep />
    </main>
  );
}
