import type { ReactNode } from "react";
import Link from "next/link";
import { SplitSection } from "@/components/SplitSection";
import { EXISTING_GUIDE, type ResourceSummary } from "@/lib/resource-articles";

/**
 * Bloc « Pour comprendre » des pages département, tribunal et type de vente : le guide des ventes
 * judiciaires et les articles à lire avant de miser, puis ce que la page ajoute. Des liens simples
 * vers des pages publiques : il sert au lecteur autant qu'au maillage interne.
 */
export function UnderstandBlock({
  intro,
  articles,
  children,
}: {
  intro?: ReactNode;
  articles: readonly ResourceSummary[];
  children?: ReactNode;
}) {
  return (
    <SplitSection id="comprendre" title="Pour comprendre">
      {intro ? <p className="mb-6 max-w-[45rem] text-ink-soft">{intro}</p> : null}
      <ul className="border-b border-rule">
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
      {children}
    </SplitSection>
  );
}
