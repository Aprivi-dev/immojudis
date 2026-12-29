import type { ReactNode } from "react";
import Link from "next/link";
import { Breadcrumb } from "@/components/Breadcrumb";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { UpcomingSaleWeeks } from "@/components/departments/UpcomingSaleWeeks";
import { PointMap } from "@/components/PointMap";
import { SplitSection } from "@/components/SplitSection";
import { buttonClasses } from "@/components/ui/primitives";
import { DEPARTMENT_PAGES_PATH, departmentItemListStructuredData } from "@/lib/department-pages";
import { FRANCE_SHAPE } from "@/lib/department-points.server";
import { formatDate } from "@/lib/format";
import { jsonLdString } from "@/lib/json-ld";
import { EXISTING_GUIDE, getResourceArticle } from "@/lib/resource-articles";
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

const TEXT_LINK = "font-semibold text-gold-text underline";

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
 * fil d'Ariane, titre-phrase et carte de France des ventes, prochaines ventes groupées par semaine (comme une page de département),
 * guide propre à la page (`children`), puis les liens vers les autres pages et les articles.
 * `data` vaut `null` quand la base n'a pas pu être lue pendant le build.
 */
export function SaleLandingView({
  page,
  data,
  eyebrow,
  heading,
  intro,
  articleSlugs,
  children,
}: {
  page: SaleLandingPage;
  data: SaleLandingData | null;
  /** Ce que montre la carte (« Ventes aux enchères · Maisons »). */
  eyebrow: string;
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
        <header className="grid items-center gap-x-10 gap-y-10 px-(--page-gutter) pb-16 lg:min-h-[42rem] lg:grid-cols-[minmax(0,1fr)_minmax(0,0.82fr)] lg:pb-20">
          <div className="min-w-0 self-stretch">
            <Breadcrumb current={page.label} />
            <h1 className="title-page mt-6 lg:mt-8">{heading}</h1>
            <p className="mt-6 max-w-[41rem] text-lg text-ink-soft">
              {intro}
              {updated ? ` D’après le catalogue public au ${updated}.` : ""}
            </p>
            {data == null ? (
              <p role="status" className="mt-4 text-ink-soft">
                La liste des ventes est momentanément indisponible ; la recherche reste accessible.
              </p>
            ) : null}
            <Link
              href={searchHref}
              className={cn(buttonClasses({ variant: "primary", size: "lg" }), "mt-8")}
            >
              {total > 1
                ? `Voir les ${count.format(total)} ventes dans la recherche`
                : total === 1
                  ? "Voir la vente dans la recherche"
                  : "Ouvrir la recherche"}
            </Link>
          </div>
          <figure className="grid justify-items-center gap-6 max-lg:px-6">
            <PointMap
              shape={FRANCE_SHAPE}
              sales={data?.positions}
              className="text-brand-navy/30 [--map-height:24rem] lg:[--map-height:38rem]"
            />
            <figcaption className="text-sm text-ink-soft">{eyebrow}</figcaption>
          </figure>
        </header>

        <div className="px-(--page-gutter)">
          <section aria-labelledby="ventes" className="border-t border-rule py-14 lg:py-20">
            <h2 id="ventes" className="title-section">
              Les prochaines ventes
            </h2>
            {sales.length > 0 ? (
              <>
                {/* « Retour » de la fiche mène à la recherche filtrée de la page : ces pages ne
                      sont pas une origine reconnue de `safeSalesReturnTo`, `/sales?…` l'est. */}
                <UpcomingSaleWeeks sales={sales} now={now} returnTo={searchHref} showDepartment />
                {sales.length < total ? (
                  <p className="mt-6 text-note text-ink-soft">
                    Les {count.format(sales.length)} prochaines ventes sont listées ici ; les autres
                    sont dans{" "}
                    <Link href={searchHref} className={TEXT_LINK}>
                      la recherche
                    </Link>
                    .
                  </p>
                ) : null}
              </>
            ) : (
              <div className="mt-6 max-w-[45rem]">
                <p className="text-lg text-ink-soft">
                  {data
                    ? "Aucune vente à venir n’est référencée pour le moment. Le catalogue est mis à jour régulièrement."
                    : "Les ventes n’ont pas pu être lues."}
                </p>
                <Link
                  href={searchHref}
                  className={cn(buttonClasses({ variant: "secondary", size: "lg" }), "mt-6")}
                >
                  Ouvrir la recherche
                </Link>
              </div>
            )}
          </section>

          {children}

          <SplitSection id="comprendre" title="Pour comprendre">
            <ul className="border-b border-rule">
              <li>
                <Link href={EXISTING_GUIDE.href} className="ruled-link">
                  Le guide des ventes aux enchères judiciaires immobilières
                </Link>
              </li>
              {articles.map((article) => (
                <li key={article.slug}>
                  <Link href={article.href} className="ruled-link">
                    <span>
                      {article.title}
                      <span className="block text-sm font-normal text-ink-soft">
                        {article.readingMinutes} min de lecture
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <Link href="/ressources" className="text-action mt-4">
              Tous les articles
            </Link>
          </SplitSection>

          <SplitSection id="autres-ventes" title="Autres ventes">
            <ul className="border-b border-rule">
              {[
                ...others.map((other) => ({ href: other.path, label: other.label })),
                { href: DEPARTMENT_PAGES_PATH, label: "Ventes par département" },
                { href: "/tribunaux", label: "Tribunaux et leur activité" },
              ].map(({ href, label }) => (
                <li key={href}>
                  <Link href={href} className="ruled-link">
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
            <p className="mt-10 max-w-[45rem] text-sm text-ink-soft">
              Ventes lues dans le catalogue public{updated ? ` au ${updated}` : ""} ; la liste peut
              évoluer et ne couvre que les sources référencées par Immojudis. Seuls le cahier des
              conditions de vente, le cahier des charges et les pièces officielles font foi. Ces
              informations ne constituent pas un conseil juridique.
            </p>
          </SplitSection>
        </div>
      </main>
    </>
  );
}
