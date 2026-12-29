import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Breadcrumb } from "@/components/Breadcrumb";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { PointStrip } from "@/components/PointStrip";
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
      <header className="relative overflow-hidden px-(--page-gutter) pt-4 lg:min-h-[46rem] lg:pt-8 lg:pb-20">
        <Breadcrumb
          trail={[{ label: "Ressources", href: "/ressources" }]}
          current="Le blog Immojudis"
        />
        <h1 className="title-page mt-5 max-w-[7.6em] lg:mt-9">
          Comprendre les enchères.
          <br />
          Éclairer vos&nbsp;décisions.
        </h1>
        <p className="mt-7 max-w-[50ch] text-lg leading-relaxed text-pretty">
          Procédures, budget, occupation, potentiel : des guides concrets pour avancer dans votre
          projet immobilier, un sujet à la fois.
        </p>
        <a href="#articles" className="text-action mt-4">
          Parcourir les articles
        </a>
        <Image
          src={EXISTING_GUIDE.image}
          alt=""
          width={1188}
          height={1324}
          sizes="(min-width: 1024px) 38vw, 280px"
          loading="eager"
          fetchPriority="high"
          className="mx-auto mt-2 w-70 lg:absolute lg:right-[5.5%] lg:bottom-0 lg:mt-0 lg:w-[min(38vw,42rem)]"
        />
      </header>

      <section
        aria-labelledby="featured-title"
        className="on-dark grid items-end gap-x-22 gap-y-10 bg-brand-navy-soft px-(--page-gutter) py-14 lg:grid-cols-[minmax(0,1fr)_26rem] lg:py-22"
      >
        <div>
          <h2 id="featured-title" className="title-section text-[clamp(36px,4.6vw,74px)]">
            {keepPunctuation(EXISTING_GUIDE.title)}
          </h2>
          <Link
            href={EXISTING_GUIDE.href}
            className={buttonClasses({ variant: "primary", size: "lg", className: "mt-9" })}
          >
            Lire le guide
          </Link>
        </div>
        <div>
          <PointStrip
            segments={[{ points: EXISTING_GUIDE.readingMinutes }]}
            grid={{ rows: 2, size: 20, gap: 8 }}
            className="max-w-full text-(--gold)"
          />
          <p className="mt-4 font-semibold">
            Le guide pour commencer
            <br />
            Guide complet · {EXISTING_GUIDE.readingMinutes} min de lecture
          </p>
          <p className="mt-3 leading-relaxed text-ink-soft">{EXISTING_GUIDE.description}</p>
        </div>
      </section>

      <ResourceLibrary articles={RESOURCE_SUMMARIES} />
      <ResourcesNextStep />
    </main>
  );
}
