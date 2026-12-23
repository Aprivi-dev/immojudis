import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ResourceCard } from "@/components/resources/ResourceCard";
import { ResourcesNextStep } from "@/components/resources/ResourcesNextStep";
import { formatDate } from "@/lib/format/dates";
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
import styles from "@/components/resources/Resources.module.css";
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
    <p className={styles.sectionLinks}>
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

  return (
    <main id="contenu" className={styles.root}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLdString(structuredData),
        }}
      />
      <div className={styles.container}>
        <nav className={styles.breadcrumb} aria-label="Fil d’Ariane">
          <Link href="/">Accueil</Link>
          <span aria-hidden="true">/</span>
          <Link href="/ressources">Ressources</Link>
          <span aria-hidden="true">/</span>
          {/* Même fil que le JSON-LD (BreadcrumbList) : Accueil, Ressources, titre de l'article. */}
          <span aria-current="page">{article.title}</span>
        </nav>
        <article>
          <header className={styles.articleHeader}>
            <p className={styles.eyebrow}>{article.category} · Le blog Immojudis</p>
            <h1>{article.title}</h1>
            <p>{article.description}</p>
            <p className={styles.meta}>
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
            </p>
          </header>
          <div className={styles.articleImage}>
            <Image
              src={article.image}
              alt=""
              fill
              sizes="(max-width: 700px) 100vw, 1240px"
              preload
            />
          </div>
          <div className={styles.articleLayout}>
            <nav className={styles.toc} aria-label="Sommaire de l’article">
              <h2>Dans cet article</h2>
              <ol>
                {article.sections.map((section) => (
                  <li key={section.id}>
                    <a href={`#${section.id}`}>{section.title}</a>
                  </li>
                ))}
                {article.faq && article.faq.length > 0 && (
                  <li>
                    <a href="#questions-frequentes">Questions fréquentes</a>
                  </li>
                )}
              </ol>
            </nav>
            <div className={styles.articleBody}>
              {article.directAnswer && (
                <p className={styles.directAnswer}>
                  <strong>La réponse en bref</strong> {article.directAnswer}
                </p>
              )}
              {article.intro.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
              <InternalLinks links={article.introLinks} />
              <aside className={styles.takeaways} aria-labelledby="takeaways-title">
                <h2 id="takeaways-title">L’essentiel à retenir</h2>
                <ul>
                  {article.takeaways.map((takeaway) => (
                    <li key={takeaway}>{takeaway}</li>
                  ))}
                </ul>
              </aside>
              {article.sections.map((section) => (
                <section key={section.id} id={section.id}>
                  <h2>{section.title}</h2>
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
                  {section.table && (
                    <div
                      className={styles.tableWrapper}
                      tabIndex={0}
                      role="region"
                      aria-label={`Tableau : ${section.title}`}
                    >
                      <table>
                        <thead>
                          <tr>
                            {section.table.headers.map((header) => (
                              <th key={header} scope="col">
                                {header}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {section.table.rows.map((row, rowIndex) => (
                            <tr key={rowIndex}>
                              {row.map((cell, cellIndex) => (
                                <td key={cellIndex}>{cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {section.callout && (
                    <aside className={styles.callout}>
                      <h3>{section.callout.title}</h3>
                      <p>{section.callout.text}</p>
                    </aside>
                  )}
                  {section.glossary && (
                    <dl className={styles.glossaryList}>
                      {section.glossary.map((entry) => (
                        <div key={entry.term}>
                          <dt>{entry.term}</dt>
                          <dd>
                            {entry.definition}
                            {(entry.href || entry.source) && (
                              <span className={styles.glossaryMeta}>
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
                <section id="questions-frequentes" className={styles.faq}>
                  <h2>Questions fréquentes</h2>
                  {article.faq.map((item) => (
                    <div key={item.question}>
                      <h3>{item.question}</h3>
                      <p>{item.answer}</p>
                    </div>
                  ))}
                </section>
              )}
              <section className={styles.sources} aria-labelledby="sources-title">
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
              <p className={styles.meta}>
                Ce guide donne des repères généraux. Les pièces de la vente et l’avis des
                professionnels qui vous accompagnent restent déterminants pour votre projet.
              </p>
            </div>
          </div>
        </article>
        <section className={styles.related} aria-labelledby="related-title">
          <p className={styles.eyebrow}>Pour poursuivre votre lecture</p>
          <h2 id="related-title">Approfondir votre projet.</h2>
          <div className={styles.grid}>
            {related.map((item) => (
              <ResourceCard key={item.slug} article={item} />
            ))}
          </div>
        </section>
        <ResourcesNextStep />
        <footer className={styles.footer}>
          <Link href="/ressources">← Tous les articles</Link>
          <Link href="/contact">Nous contacter</Link>
        </footer>
      </div>
    </main>
  );
}
