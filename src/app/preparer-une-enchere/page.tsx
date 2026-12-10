import type { Metadata } from "next";
import Link from "next/link";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { Card, PageShell } from "@/components/ui/primitives";
import {
  PREPARATION_GLOSSARY,
  PREPARATION_PATH,
  PREPARATION_STEPS,
  preparationStepArticles,
} from "@/lib/auction-preparation";
import { linkPrefetch } from "@/lib/navigation";
import { pageMetadata } from "@/lib/page-metadata";
import { EXISTING_GUIDE } from "@/lib/resource-articles";

const LINK_CLASS = "inline-flex min-h-11 items-center font-semibold text-gold-text underline";

const TITLE = "Préparer une enchère";

// Étapes, textes et rattachement des articles : `src/lib/auction-preparation.ts`.
export const metadata: Metadata = pageMetadata({
  path: PREPARATION_PATH,
  title: "Préparer une enchère immobilière : les étapes",
  description:
    "De la recherche d’une vente à l’après-adjudication : les étapes d’une enchère immobilière, avec les guides et les outils d’Immojudis qui détaillent chacune.",
});

export default function Page() {
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: TITLE, path: PREPARATION_PATH }]} />
      <PageShell
        eyebrow={TITLE}
        title="Préparer une enchère, étape par étape"
        description="Les étapes d’un achat aux enchères, de la recherche d’une vente à l’après-adjudication, avec les guides et les outils du site qui les détaillent."
        width="narrow"
      >
        <div className="mb-6 space-y-3 leading-relaxed text-ink-soft">
          <p>
            Les guides décrivent surtout la vente au tribunal ; pour une vente chez le notaire ou de
            l’État, le cahier des charges de chaque vente fait foi. Les règles générales sont
            réunies dans{" "}
            <Link href={EXISTING_GUIDE.href} className="font-semibold text-gold-text underline">
              le guide des ventes immobilières judiciaires
            </Link>
            , et les termes employés sont définis dans{" "}
            <Link
              href={PREPARATION_GLOSSARY.href}
              className="font-semibold text-gold-text underline"
            >
              le glossaire des enchères immobilières
            </Link>
            . Ce que fait Immojudis à chaque étape est présenté sur{" "}
            <Link href="/comment-ca-marche" className="font-semibold text-gold-text underline">
              Comment ça marche
            </Link>
            .
          </p>
        </div>

        <ol className="grid gap-5" aria-label="Les étapes de la préparation">
          {PREPARATION_STEPS.map((step, index) => {
            const articles = preparationStepArticles(step.id);
            const headingId = `etape-${step.id}`;
            return (
              <li key={step.id}>
                <Card as="section" aria-labelledby={headingId}>
                  <p className="text-sm font-semibold text-gold-text" aria-hidden>
                    Étape {index + 1}
                  </p>
                  <h2 id={headingId} className="mt-1 font-display text-2xl font-semibold">
                    <span className="sr-only">Étape {index + 1} : </span>
                    {step.title}
                  </h2>
                  <div className="mt-3 space-y-3 leading-relaxed text-ink-soft">
                    {step.paragraphs.map((paragraph) => (
                      <p key={paragraph}>{paragraph}</p>
                    ))}
                  </div>
                  {articles.length > 0 ? (
                    <>
                      <h3 className="mt-4 font-semibold">À lire</h3>
                      <ul className="mt-1">
                        {articles.map((article) => (
                          <li key={article.slug}>
                            <Link href={article.href} className={LINK_CLASS}>
                              {article.title}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                  {step.tools.length > 0 ? (
                    <>
                      <h3 className="mt-4 font-semibold">Sur Immojudis</h3>
                      <ul className="mt-1">
                        {step.tools.map((tool) => (
                          <li key={tool.href + tool.label}>
                            <Link
                              href={tool.href}
                              prefetch={linkPrefetch(tool.href)}
                              className={LINK_CLASS}
                            >
                              {tool.label}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </Card>
              </li>
            );
          })}
        </ol>

        <Card as="aside" className="mt-8 bg-surface-muted" aria-label="Portée de cette page">
          <p className="text-ink-soft">
            Ces étapes décrivent la démarche en général : seules les pièces officielles de chaque
            vente font foi ; pour une vente précise, seul un avocat peut vous conseiller.
          </p>
        </Card>
      </PageShell>
    </>
  );
}
