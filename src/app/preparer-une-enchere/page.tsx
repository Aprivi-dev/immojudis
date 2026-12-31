import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/PageShell";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { Breadcrumb } from "@/components/Breadcrumb";
import {
  PREPARATION_GLOSSARY,
  PREPARATION_PATH,
  PREPARATION_STEPS,
  preparationStepArticles,
} from "@/lib/auction-preparation";
import { linkPrefetch, type SiteLink } from "@/lib/navigation";
import { keepPunctuation } from "@/lib/format/typography";
import { pageMetadata } from "@/lib/page-metadata";
import { EXISTING_GUIDE, type ResourceArticle } from "@/lib/resource-articles";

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
        <PageHeader
          breadcrumb={<Breadcrumb current={TITLE} />}
          title="Préparer une enchère, étape par étape"
          description={
            <>
              Les termes employés sont définis dans{" "}
              <Link href={PREPARATION_GLOSSARY.href} className={INLINE_LINK}>
                le glossaire
              </Link>{" "}
              et les règles au tribunal dans{" "}
              <Link href={EXISTING_GUIDE.href} className={INLINE_LINK}>
                le guide des ventes judiciaires
              </Link>
              .
            </>
          }
        />

        <ol className="px-(--page-gutter)" aria-label="Les étapes de la préparation">
          {PREPARATION_STEPS.map((step, index) => {
            const headingId = `etape-${step.id}`;
            return (
              <li key={step.id} className="border-t border-rule">
                <section
                  aria-labelledby={headingId}
                  className="grid gap-x-14 gap-y-5 py-8 lg:grid-cols-2 lg:py-10"
                >
                  <div>
                    <h2 id={headingId} className="title-item">
                      {index + 1}. {step.title}
                    </h2>
                    <div className="mt-4 max-w-[60ch] space-y-3 leading-relaxed text-pretty">
                      {step.paragraphs.map((paragraph) => (
                        <p key={paragraph}>{paragraph}</p>
                      ))}
                    </div>
                  </div>
                  <StepLinks tools={step.tools} guides={preparationStepArticles(step.id)} />
                </section>
              </li>
            );
          })}
        </ol>

        <p className="max-w-[80ch] border-t border-rule px-(--page-gutter) py-8 text-note leading-relaxed text-ink-soft">
          Ces étapes décrivent la démarche en général : seules les pièces officielles de chaque
          vente font foi&nbsp;; pour une vente précise, seuls un avocat ou un notaire peuvent vous
          conseiller.
        </p>
      </main>
    </>
  );
}

const INLINE_LINK = "font-semibold underline underline-offset-4 hover:decoration-2";

/** Guides affichés d'emblée ; les suivants s'ouvrent à la demande. */
const VISIBLE_GUIDES = 2;

/** Les liens d'une étape : l'outil du site, les premiers guides, puis les autres repliés. */
function StepLinks({
  tools,
  guides,
}: {
  tools: readonly SiteLink[];
  guides: readonly ResourceArticle[];
}) {
  // Un repli d'une seule ligne coûte autant de place que la ligne elle-même.
  const visible = guides.length === VISIBLE_GUIDES + 1 ? guides.length : VISIBLE_GUIDES;
  const more = guides.slice(visible);
  return (
    <div className="border-b border-rule">
      <ul>
        {tools.map((link) => (
          <StepLink key={link.href + link.label} {...link} />
        ))}
        {guides.slice(0, visible).map((guide) => (
          <StepLink key={guide.href} href={guide.href} label={guide.title} />
        ))}
      </ul>
      {more.length > 0 ? (
        <details>
          <summary className="ruled-link">Voir les {more.length} autres guides</summary>
          <ul>
            {more.map((guide) => (
              <StepLink key={guide.href} href={guide.href} label={guide.title} />
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function StepLink({ href, label }: SiteLink) {
  return (
    <li>
      <Link href={href} prefetch={linkPrefetch(href)} className="ruled-link">
        {keepPunctuation(label)}
      </Link>
    </li>
  );
}
