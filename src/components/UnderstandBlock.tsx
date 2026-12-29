import Link from "next/link";
import { SplitSection } from "@/components/SplitSection";
import { EXISTING_GUIDE, type ResourceSummary } from "@/lib/resource-articles";

export type UnderstandLink = {
  href: string;
  label: string;
  /** Précision après le lien, « (12 ventes) » par exemple. */
  detail?: string;
};

/**
 * Bloc « Pour comprendre » des pages département et tribunal : le guide des ventes judiciaires,
 * deux articles à lire avant de miser et, selon la page, les départements limitrophes ou les
 * autres tribunaux du département. Des liens simples vers des pages publiques, sans promesse
 * chiffrée : il sert au lecteur autant qu'au maillage interne.
 */
export function UnderstandBlock({
  articles,
  nearbyTitle,
  nearby,
}: {
  articles: readonly ResourceSummary[];
  nearbyTitle?: string;
  nearby?: readonly UnderstandLink[];
}) {
  return (
    <SplitSection id="comprendre" title="Pour comprendre">
      <p className="max-w-[45rem] text-ink-soft">
        Une vente judiciaire suit des règles précises : avocat obligatoire, dossier à lire avant la
        visite, frais en plus du prix. Ces pages les expliquent.
      </p>
      <ul className="mt-6 border-b border-rule">
        <li>
          <Link href={EXISTING_GUIDE.href} className="ruled-link">
            <span>
              Le guide des ventes aux enchères judiciaires immobilières{" "}
              <span className="block text-sm font-normal text-ink-soft">
                {EXISTING_GUIDE.readingMinutes} min de lecture
              </span>
            </span>
          </Link>
        </li>
        {articles.map((article) => (
          <li key={article.slug}>
            <Link href={article.href} className="ruled-link">
              <span>
                {article.title}{" "}
                <span className="block text-sm font-normal text-ink-soft">
                  {article.readingMinutes} min de lecture
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {nearby?.length ? (
        <>
          <h3 className="title-row mt-10 mb-4">{nearbyTitle}</h3>
          <ul className="border-b border-rule">
            {nearby.map((item) => (
              <li key={item.href}>
                <Link href={item.href} className="ruled-link">
                  <span>
                    {item.label}
                    {item.detail ? (
                      <span className="font-normal text-ink-soft"> {item.detail}</span>
                    ) : null}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </SplitSection>
  );
}
