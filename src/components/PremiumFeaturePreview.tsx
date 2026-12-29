"use client";

import Link from "next/link";
import { PointStrip } from "@/components/PointStrip";
import { buttonClasses } from "@/components/ui/primitives";
import { useAnalysisCheckoutOpen } from "@/hooks/use-analysis-checkout-open";
import type { PointGrid } from "@/lib/point-grid";

/** La place d'une figure de l'offre Analyse : le même carré de points vides sous chaque libellé. */
const PLACEHOLDER_GRID: PointGrid = { rows: 5, size: 9, gap: 4 };
const PLACEHOLDER_POINTS = 50;

/** Les valeurs réservées n'arrivent jamais au navigateur : leur place est dessinée en points vides. */
export function PremiumFeaturePreview({
  title,
  description,
  labels,
  compact = false,
}: {
  title: string;
  description: string;
  labels: readonly string[];
  /**
   * Une ligne au lieu de l'aperçu : pour une fonction annoncée sous le contenu principal
   * (ex. le suivi des changements sous les favoris), sans lui voler la place.
   */
  compact?: boolean;
}) {
  const checkoutOpen = useAnalysisCheckoutOpen();
  if (compact) {
    return (
      <section
        className="flex flex-wrap items-center justify-between gap-x-10 gap-y-2 border-y border-rule py-4"
        aria-label={title}
      >
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="font-sans text-base font-semibold tracking-normal">{title}</h3>
          <p className="mt-0.5 text-sm text-ink-soft">{description}</p>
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
  return (
    <section
      className="grid gap-x-20 gap-y-8 border-t border-rule pt-14 lg:grid-cols-[1fr_1.25fr]"
      aria-label={title}
    >
      <div>
        <h3 className="title-section">{title}</h3>
        <p className="mt-4 text-sm text-ink-soft">Offre Analyse</p>
      </div>
      <div>
        <div className="grid grid-cols-3 gap-x-8" aria-hidden="true">
          {labels.map((label) => (
            <div key={label} className="grid content-between gap-4 border-t border-rule pt-3">
              <p className="text-sm text-ink-soft">{label}</p>
              <div className="overflow-hidden">
                <PointStrip
                  segments={[{ points: PLACEHOLDER_POINTS, hollow: true }]}
                  grid={PLACEHOLDER_GRID}
                  className="text-ink-soft"
                />
              </div>
            </div>
          ))}
        </div>
        <p className="mt-8 max-w-[45rem]">{description}</p>
        {checkoutOpen === true ? (
          <p className="mt-3 max-w-[45rem] text-sm text-ink-soft">
            L’offre Analyse est proposée sur abonnement mensuel, prélevé chaque mois jusqu’à
            résiliation, résiliable à tout moment.
          </p>
        ) : checkoutOpen === false ? (
          <p className="mt-3 max-w-[45rem] text-sm text-ink-soft">
            L’offre Analyse n’est pas encore ouverte à la souscription.
          </p>
        ) : null}
        <div className="mt-6 flex flex-wrap items-center gap-x-7 gap-y-3">
          {/* Souscription fermée (ou état pas encore connu) : un lien discret, pas le bouton d'un achat
              qui n'existe pas encore. Le bouton revient quand l'offre est vraiment ouverte. */}
          <Link
            href="/offres"
            className={
              checkoutOpen === true
                ? buttonClasses({ variant: "primary", size: "lg" })
                : "text-action"
            }
          >
            Découvrir l’offre Analyse
          </Link>
          <Link href="/annonce-exemple" className="text-action">
            Voir une analyse exemple
          </Link>
        </div>
      </div>
    </section>
  );
}
