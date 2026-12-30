import type { ReactNode } from "react";
import Link from "next/link";
import { Breadcrumb } from "@/components/Breadcrumb";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { UpcomingSaleWeeks } from "@/components/departments/UpcomingSaleWeeks";
import { PointMap } from "@/components/PointMap";
import { SplitSection } from "@/components/SplitSection";
import { UnderstandBlock } from "@/components/UnderstandBlock";
import { buttonClasses } from "@/components/ui/primitives";
import { DEPARTMENT_PAGES_PATH, departmentItemListStructuredData } from "@/lib/department-pages";
import { FRANCE_SHAPE } from "@/lib/department-points.server";
import { formatDate } from "@/lib/format";
import { jsonLdString } from "@/lib/json-ld";
import { getResourceArticle } from "@/lib/resource-articles";
import {
  SALE_LANDING_PAGES,
  saleLandingSearchPath,
  visibleSaleLandingKeys,
  type SaleLandingData,
  type SaleLandingPage,
} from "@/lib/sale-landing-pages";
import { siteOrigin } from "@/lib/site-url";
import { cn } from "@/lib/utils";

const count = new Intl.NumberFormat("fr-FR");

/** Une section du guide d'une page (titre de niveau 2 et texte). */
export function SaleLandingSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <SplitSection id={id} title={title}>
      <div className="grid max-w-[46rem] gap-4 text-ink-strong">{children}</div>
    </SplitSection>
  );
}

/**
 * Page d'atterrissage par type de bien ou de vente (`sale-landing-pages.ts`), rendue côté serveur :
 * fil d'Ariane, titre-phrase et carte de France des ventes, prochaines ventes groupées par semaine (comme une page de
 * département),
 * guide propre à la page (`children`), puis les liens vers les autres pages et les articles.
 * `data` vaut `null` quand la base n'a pas pu être lue pendant le build.
 */
export function SaleLandingView({
  page,
  data,
  heading,
  intro,
  articleSlugs,
  children,
}: {
  page: SaleLandingPage;
  data: SaleLandingData | null;
  /** Contenu du h1, accordé au nombre de ventes. */
  heading: ReactNode;
  intro: string;
  /** Articles de `/ressources` proposés dans « Pour comprendre » (un article absent est ignoré). */
  articleSlugs: readonly string[];
  children: ReactNode;
}) {
  const now = new Date();
  const total = data?.upcomingCount ?? 0;
  const sales = data?.sales ?? [];
  const searchHref = saleLandingSearchPath(page);
  const updated = data ? formatDate(data.generatedAt, null) : null;
  const itemList = departmentItemListStructuredData(siteOrigin(), sales);
  const others = visibleSaleLandingKeys()
    .filter((key) => key !== page.key)
    .map((key) => SALE_LANDING_PAGES[key]);
  const articles = articleSlugs.flatMap((slug) => {
    const article = getResourceArticle(slug);
    return article ? [article] : [];
  });

  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: page.label, path: page.path }]} />
      {itemList ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonLdString(itemList) }}
        />
      ) : null}
      <main id="contenu">
        <header className="grid gap-x-10 px-(--page-gutter) pb-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)]">
          <div className="min-w-0">
            <Breadcrumb current={page.label} />
            <h1 className="title-page mt-6 lg:mt-8">{heading}</h1>
            <p className="mt-4 max-w-[41rem] text-lg text-ink-soft">{intro}</p>
            {data == null ? (
              <p role="status" className="mt-4 text-ink-soft">
                La liste des ventes est momentanément indisponible ; la recherche reste accessible.
              </p>
            ) : null}
            <Link
              href={data && total === 0 ? "/sales" : searchHref}
              className={cn(buttonClasses({ variant: "primary", size: "lg" }), "mt-8")}
            >
              {total > 1
                ? "Voir les ventes sur la carte"
                : total === 1
                  ? "Voir la vente sur la carte"
                  : "Voir les ventes"}
            </Link>
          </div>
          <figure className="grid justify-items-center max-lg:hidden">
            <PointMap
              shape={FRANCE_SHAPE}
              sales={data?.positions}
              className="text-brand-navy/30 [--map-height:18rem]"
            />
          </figure>
        </header>

        <div className="px-(--page-gutter)">
          {sales.length > 0 ? (
            <section aria-labelledby="ventes" className="border-t border-rule py-10 lg:py-14">
              <h2 id="ventes" className="title-section">
                Les prochaines ventes
              </h2>
              {/* « Retour » de la fiche mène à la recherche filtrée de la page : ces pages ne
                    sont pas une origine reconnue de `safeSalesReturnTo`, `/sales?…` l'est. */}
              <UpcomingSaleWeeks sales={sales} now={now} returnTo={searchHref} showDepartment />
              {sales.length < total ? (
                <Link
                  href={searchHref}
                  className={cn(buttonClasses({ variant: "secondary", size: "lg" }), "mt-8")}
                >
                  Voir les {count.format(total)} ventes
                </Link>
              ) : null}
            </section>
          ) : null}

          {children}

          <UnderstandBlock articles={articles}>
            <Link href="/ressources" className="text-action mt-4">
              Tous les articles
            </Link>
          </UnderstandBlock>

          <SplitSection id="autres-ventes" title="Autres ventes">
            <ul className="border-b border-rule">
              {[
                ...others.map((other) => ({ href: other.path, label: other.label })),
                { href: DEPARTMENT_PAGES_PATH, label: "Ventes par département" },
                { href: "/tribunaux", label: "Ventes par tribunal" },
              ].map(({ href, label }) => (
                <li key={href}>
                  <Link href={href} className="ruled-link">
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
            <p className="mt-8 max-w-[45rem] text-sm text-ink-soft">
              Ventes relevées{updated ? ` au ${updated}` : ""} ; la liste peut évoluer et ne couvre
              que les sources référencées par Immojudis. Seuls le cahier des conditions de vente, le
              cahier des charges et les pièces officielles font foi. Ces informations ne constituent
              pas un conseil juridique.
            </p>
          </SplitSection>
        </div>
      </main>
    </>
  );
}
