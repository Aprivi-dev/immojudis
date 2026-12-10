"use client";

import { Suspense, useMemo, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { SaleStepLink } from "@/components/sale-detail/SaleStepLink";
import { formatNumber } from "@/lib/format";
import { SALE_RETURN_PARAM, safeSalesReturnTo } from "@/lib/navigation";
import { parseSearchTrail, readSearchTrail, searchTrailStep } from "@/lib/search/search-trail";

/** La liste gardée ne change pas tant que la fiche est affichée : rien à écouter. */
const noSubscription = () => () => undefined;
/** Le serveur ne voit pas l'onglet : aucune navigation dans le HTML (ni pour un robot). */
const noTrailOnServer = () => null;

const STEP_CLASS =
  "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-md px-2 text-sm font-semibold sm:px-3";
const STEP_LINK_CLASS =
  "text-brand-navy transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft";

/**
 * Où mène une flèche : la vente voisine dans la page de résultats ; en bout de page, la page de
 * résultats d'avant ou d'après ; aux vrais bouts de la recherche, nulle part (case grisée).
 */
function stepTarget(
  direction: "previous" | "next",
  saleHref: string | undefined,
  pageHref: string | undefined,
) {
  const previous = direction === "previous";
  if (saleHref) {
    const label = previous
      ? "Vente précédente de votre recherche"
      : "Vente suivante de votre recherche";
    return { href: saleHref, label };
  }
  if (pageHref) {
    const label = previous ? "Page précédente des résultats" : "Page suivante des résultats";
    return { href: pageHref, label };
  }
  return undefined;
}

function TrailNav({ saleId, className }: { saleId: string; className: string }) {
  // L'origine est lue dans l'adresse de la fiche dès son premier rendu : la fiche, elle, ne la lit
  // qu'une fois affichée, et le bandeau arriverait un rendu plus tard en poussant la page.
  const from = useSearchParams()?.get(SALE_RETURN_PARAM);
  const raw = useSyncExternalStore(noSubscription, readSearchTrail, noTrailOnServer);
  const trail = useMemo(() => parseSearchTrail(raw), [raw]);
  const step = searchTrailStep(trail, saleId, safeSalesReturnTo(from));
  if (!step) return null;
  return (
    <nav
      aria-label="Ventes de votre recherche"
      data-testid="sale-search-trail-nav"
      className={`flex items-center justify-between gap-2 rounded-lg border border-line bg-white p-1 ${className}`}
    >
      <SaleStepLink
        direction="previous"
        target={stepTarget("previous", step.previousHref, step.previousPageHref)}
        className={STEP_CLASS}
        linkClassName={STEP_LINK_CLASS}
        // Mobile : la flèche seule ; le mot à partir de `sm`, dans le nom accessible partout.
        word="Précédente"
        // Comme les cartes de la liste : la fiche ou la page voisine ne se charge qu'au clic.
        prefetch={false}
      />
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
      <SaleStepLink
        direction="next"
        target={stepTarget("next", step.nextHref, step.nextPageHref)}
        className={STEP_CLASS}
        linkClassName={STEP_LINK_CLASS}
        word="Suivante"
        prefetch={false}
      />
    </nav>
  );
}

/**
 * « ‹ 3 sur 24 dans votre recherche › » sous le haut de la fiche, quand elle a été ouverte depuis la
 * page de résultats gardée dans l'onglet (voir `search-trail.ts`). Rien sinon : ni espace réservé,
 * ni message. Les liens mènent aux fiches voisines avec la même origine (`?from=`) : « Retour »
 * ramène toujours à la recherche, sur la carte de la dernière vente vue.
 *
 * `useSearchParams` sur une page générée à l'avance : le contenu de cette limite `Suspense` n'est
 * rendu que dans le navigateur, et le HTML du serveur n'en contient rien.
 */
export function SaleSearchTrailNav({
  saleId,
  className = "",
}: {
  saleId: string;
  className?: string;
}) {
  return (
    <Suspense fallback={null}>
      <TrailNav saleId={saleId} className={className} />
    </Suspense>
  );
}
