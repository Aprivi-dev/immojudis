import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Breadcrumb } from "@/components/Breadcrumb";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { ResourceLibrary } from "@/components/resources/ResourceLibrary";
import { ResourcesNextStep } from "@/components/resources/ResourcesNextStep";
import { buttonClasses } from "@/components/ui/primitives";
import { keepPunctuation } from "@/lib/format/typography";
import { EXISTING_GUIDE, RESOURCE_SUMMARIES } from "@/lib/resource-articles";
import { pageMetadata } from "@/lib/page-metadata";
import { siteOrigin } from "@/lib/site-url";
import { jsonLdString } from "@/lib/json-ld";

const title = "Ressources : le blog des enchères immobilières";
const description =
  "Les guides Immojudis pour comprendre les enchères immobilières, analyser un bien, vérifier son occupation et construire un budget avant d’enchérir.";

export const metadata: Metadata = pageMetadata({ path: "/ressources", title, description });

/** Le guide en vedette au-dessus n'est pas répété dans la liste. */
const ARTICLES = RESOURCE_SUMMARIES.filter(({ slug }) => slug !== EXISTING_GUIDE.slug);

export default function Page() {
  const origin = siteOrigin();
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: title,
    description,
    url: `${origin}/ressources`,
    mainEntity: {
      "@type": "ItemList",
      itemListElement: RESOURCE_SUMMARIES.map((article, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: article.title,
        url: `${origin}${article.href}`,
      })),
    },
  };

  return (
    <main id="contenu" data-flush-footer>
      <BreadcrumbJsonLd trail={[{ name: "Ressources", path: "/ressources" }]} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLdString(structuredData),
        }}
      />
      <header className="flex items-end justify-between gap-x-14 px-(--page-gutter) pt-4 lg:pt-6">
        <div className="pb-8 lg:pb-12">
          <Breadcrumb current="Ressources" />
          <h1 className="title-page mt-4 lg:mt-6">Guides des enchères immobilières</h1>
        </div>
        <Image
          src={EXISTING_GUIDE.image}
          alt=""
          width={1188}
          height={1324}
          sizes="16rem"
          className="w-64 shrink-0 max-lg:hidden"
        />
      </header>

      <section
        aria-labelledby="featured-title"
        className="on-dark flex flex-wrap items-end justify-between gap-x-22 gap-y-6 bg-brand-navy-soft px-(--page-gutter) py-10 lg:py-12"
      >
        <div className="max-w-[46rem]">
          <h2 id="featured-title" className="title-section">
            {keepPunctuation(EXISTING_GUIDE.title)}
          </h2>
          <p className="mt-4 leading-relaxed text-ink-soft">{EXISTING_GUIDE.description}</p>
          <p className="mt-2 text-note text-ink-soft">
            {EXISTING_GUIDE.readingMinutes} min de lecture
          </p>
        </div>
        <Link
          href={EXISTING_GUIDE.href}
          className={buttonClasses({ variant: "primary", size: "lg" })}
        >
          Lire le guide
        </Link>
      </section>

      <ResourceLibrary articles={ARTICLES} />
      <ResourcesNextStep />
    </main>
  );
}
