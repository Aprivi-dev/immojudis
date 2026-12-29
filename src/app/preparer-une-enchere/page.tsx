import type { Metadata } from "next";
import Link from "next/link";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { HomePainting } from "@/components/home/HomePainting";
import { Breadcrumb } from "@/components/Breadcrumb";
import { ReadingHeader } from "@/components/reading/ReadingLayout";
import {
  PREPARATION_GLOSSARY,
  PREPARATION_PATH,
  PREPARATION_STEPS,
  preparationStepArticles,
} from "@/lib/auction-preparation";
import { linkPrefetch, type SiteLink } from "@/lib/navigation";
import { keepPunctuation } from "@/lib/format/typography";
import { pageMetadata } from "@/lib/page-metadata";
import { EXISTING_GUIDE } from "@/lib/resource-articles";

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
      <main id="contenu" data-flush-footer>
        <ReadingHeader
          breadcrumb={<Breadcrumb current={TITLE} />}
          title="Préparer une enchère, étape par étape"
          description={
            <>
              <p>
                Les étapes d’un achat aux enchères, de la recherche d’une vente à
                l’après-adjudication, avec les guides et les outils du site qui les détaillent.
              </p>
              <p className="mt-4 text-note text-ink-soft">
                Les guides décrivent surtout la vente au tribunal&nbsp;; pour une vente chez le
                notaire ou de l’État, le cahier des charges de chaque vente fait foi. Les règles
                générales sont réunies dans{" "}
                <Link href={EXISTING_GUIDE.href} className={INLINE_LINK}>
                  le guide des ventes immobilières judiciaires
                </Link>
                , et les termes employés sont définis dans{" "}
                <Link href={PREPARATION_GLOSSARY.href} className={INLINE_LINK}>
                  le glossaire des enchères immobilières
                </Link>
                . Ce que fait Immojudis à chaque étape est présenté sur{" "}
                <Link href="/comment-ca-marche" className={INLINE_LINK}>
                  Comment ça marche
                </Link>
                .
              </p>
            </>
          }
        />

        <ol className="px-(--page-gutter)" aria-label="Les étapes de la préparation">
          {PREPARATION_STEPS.map((step, index) => {
            const articles = preparationStepArticles(step.id);
            const headingId = `etape-${step.id}`;
            return (
              <li key={step.id} className="border-t border-rule">
                <section
                  aria-labelledby={headingId}
                  className="grid gap-x-10 gap-y-6 py-10 lg:grid-cols-[clamp(5rem,9vw,8.5rem)_minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-x-14 lg:py-16"
                >
                  <span
                    aria-hidden
                    className="figure text-[clamp(80px,10.5vw,164px)] leading-[0.72] text-gold-text"
                  >
                    {index + 1}
                  </span>
                  <div>
                    <h2 id={headingId} className="title-section text-[clamp(32px,3.2vw,50px)]">
                      <span className="sr-only">Étape {index + 1} : </span>
                      {step.title}
                    </h2>
                    <div className="mt-5 max-w-[60ch] space-y-4 leading-relaxed text-pretty">
                      {step.paragraphs.map((paragraph) => (
                        <p key={paragraph}>{paragraph}</p>
                      ))}
                    </div>
                  </div>
                  <div className="grid content-start gap-y-8">
                    <StepLinks title="À lire" links={articles.map(articleLink)} />
                    <StepLinks title="Sur Immojudis" links={step.tools} />
                  </div>
                </section>
              </li>
            );
          })}
        </ol>

        <aside
          aria-label="Portée de cette page"
          className="on-dark grid items-center gap-x-20 bg-brand-navy-soft lg:grid-cols-[minmax(0,1fr)_40%]"
        >
          <div className="px-(--page-gutter) py-14 lg:py-22 lg:pr-0">
            <p className="figure max-w-[30em] text-[clamp(26px,2.5vw,38px)] leading-[1.16] text-pretty">
              Ces étapes décrivent la démarche en général : seules les pièces officielles de chaque
              vente font foi&nbsp;; pour une vente précise, seul un avocat peut vous conseiller.
            </p>
          </div>
          <div className="relative min-h-80 self-stretch lg:min-h-[34rem] lg:[mask-image:linear-gradient(90deg,transparent,#000_18%)] [&>img]:object-cover [&>img]:object-[60%_70%]">
            <HomePainting name="retable-pieces" alt="" sizes="(min-width: 1024px) 40vw, 100vw" />
          </div>
        </aside>
      </main>
    </>
  );
}

const INLINE_LINK = "font-semibold underline underline-offset-4 hover:decoration-2";

const articleLink = ({ href, title }: { href: string; title: string }): SiteLink => ({
  href,
  label: title,
});

/** Les liens d'une étape, un par ligne ; rien quand elle n'en a pas. */
function StepLinks({ title, links }: { title: string; links: readonly SiteLink[] }) {
  if (links.length === 0) return null;
  return (
    <div>
      <h3 className="mb-3 font-sans font-semibold">{title}</h3>
      <ul className="border-b border-rule">
        {links.map((link) => (
          <li key={link.href + link.label}>
            <Link href={link.href} prefetch={linkPrefetch(link.href)} className="ruled-link">
              {keepPunctuation(link.label)}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
