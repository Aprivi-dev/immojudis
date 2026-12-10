"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import ChevronLeft from "lucide-react/dist/esm/icons/chevron-left.js";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right.js";
import { formatNumber } from "@/lib/format";
import { readSearchTrail, searchTrailStep } from "@/lib/search/search-trail";

/** La liste gardée ne change pas tant que la fiche est affichée : rien à écouter. */
const noSubscription = () => () => undefined;
/** Le serveur ne voit pas l'onglet : aucune navigation dans le HTML (ni pour un robot). */
const noTrailOnServer = () => null;

function StepLink({ href, direction }: { href?: string; direction: "previous" | "next" }) {
  const previous = direction === "previous";
  const Icon = previous ? ChevronLeft : ChevronRight;
  const word = previous ? "Précédente" : "Suivante";
  const className =
    "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-md px-2 text-sm font-semibold sm:px-3";
  // Mobile : la flèche seule ; le mot à partir de `sm`, dans le nom accessible du lien partout.
  const content = (
    <>
      {previous ? <Icon className="h-5 w-5" aria-hidden /> : null}
      <span className="hidden sm:inline">{word}</span>
      {previous ? null : <Icon className="h-5 w-5" aria-hidden />}
    </>
  );
  // En bout de page de résultats : la place reste, grisée, pour que le repère ne bouge pas.
  if (!href) {
    return (
      <span className={`${className} text-ink-soft opacity-40`} aria-hidden>
        {content}
      </span>
    );
  }
  return (
    <Link
      href={href}
      // Comme les cartes de la liste : la fiche voisine ne se charge qu'au clic.
      prefetch={false}
      className={`${className} text-brand-navy transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft`}
      aria-label={`Vente ${word.toLowerCase()} de votre recherche`}
    >
      {content}
    </Link>
  );
}

/**
 * « ‹ 3 sur 24 dans votre recherche › » sous le haut de la fiche, quand elle a été ouverte depuis la
 * page de résultats gardée dans l'onglet (voir `search-trail.ts`). Rien sinon : ni espace réservé,
 * ni message. Les liens mènent aux fiches voisines avec la même origine : « Retour » ramène toujours
 * à la recherche, sur la carte de la dernière vente vue.
 */
export function SaleSearchTrailNav({
  saleId,
  returnTo,
  className = "",
}: {
  saleId: string;
  returnTo: string | undefined;
  className?: string;
}) {
  const trail = useSyncExternalStore(noSubscription, readSearchTrail, noTrailOnServer);
  const step = searchTrailStep(trail, saleId, returnTo);
  if (!step) return null;
  return (
    <nav
      aria-label="Ventes de votre recherche"
      data-testid="sale-search-trail-nav"
      className={`flex items-center justify-between gap-2 rounded-lg border border-line bg-white p-1 ${className}`}
    >
      <StepLink href={step.previousHref} direction="previous" />
      <p className="min-w-0 text-center text-sm leading-snug text-ink-soft">
        {step.total == null ? (
          "Dans votre recherche"
        ) : (
          <>
            <span className="font-semibold tabular-nums text-foreground">
              {formatNumber(step.position)} sur {formatNumber(step.total)}
            </span>{" "}
            dans votre recherche
          </>
        )}
      </p>
      <StepLink href={step.nextHref} direction="next" />
    </nav>
  );
}
