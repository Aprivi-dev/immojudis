"use client";

import Link from "next/link";
import { useAnalysisCheckoutOpen } from "@/hooks/use-analysis-checkout-open";

/** Une fonction de l'offre Analyse annoncée en une ligne, sous le contenu principal. */
export function PremiumFeaturePreview({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  const checkoutOpen = useAnalysisCheckoutOpen();
  return (
    <section
      className="flex flex-wrap items-center justify-between gap-x-10 gap-y-2 border-y border-rule py-4"
      aria-label={title}
    >
      <div className="min-w-0 flex-1 basis-64">
        <h3 className="font-sans text-base font-semibold tracking-normal">{title}</h3>
        <p className="mt-0.5 max-w-[45rem] text-sm text-ink-soft">{description}</p>
        {checkoutOpen === false ? (
          <p className="mt-1 text-sm text-ink-soft">
            L’offre Analyse n’est pas encore ouverte à la souscription.
          </p>
        ) : null}
      </div>
      <Link href="/offres" className="text-action">
        Découvrir l’offre Analyse
      </Link>
    </section>
  );
}
