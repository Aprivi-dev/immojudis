"use client";

import { useEffect } from "react";
import dynamic from "next/dynamic";
import { DepartmentAlertProposal } from "@/components/DepartmentAlertProposalLazy";
import { MapboxPreconnect } from "@/components/MapboxPreconnect";
import Link from "next/link";
import { SaleDetailSkeleton } from "@/components/SaleDetailFallbacks";
import { buttonClasses } from "@/components/ui/primitives";
import { useAuth } from "@/hooks/use-auth";
import { loginPathWithRedirect } from "@/lib/navigation";
import { FIRST_OPENED_SALE_TEXT, FREE_ACCESS_LINE } from "@/lib/sale-unlocks";
import type { MarketEstimate } from "@/lib/market.server";
import type { CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import type { AuctionSale } from "@/lib/types";
import { trackProductEvent } from "@/lib/product-events";

const AnalysisSaleDetailView = dynamic(
  () =>
    import("@/components/SimplifiedSaleDetailView").then((module) => module.AnalysisSaleDetailView),
  { loading: () => <SaleDetailSkeleton /> },
);

/**
 * Sous la synthèse de l'exemple, à portée du visiteur convaincu : l'inscription, avec la
 * ligne du compte gratuit. Rien pour une personne connectée.
 */
function ExampleSummarySignup() {
  const { user } = useAuth();
  if (user) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-3" data-testid="example-summary-cta">
      <Link
        href={loginPathWithRedirect("/sales", { reason: "exemple" })}
        className={buttonClasses({ variant: "primary", size: "lg" })}
      >
        Créer mon compte gratuit
      </Link>
      <p className="text-note text-ink-soft">{FREE_ACCESS_LINE}</p>
    </div>
  );
}

/**
 * Mention « Exemple fictif », en tête du contenu de la fiche : sous la pilule de navigation (avant la
 * page, l'en-tête fixe la barrait), dans la couleur `warning` de la charte. Un repère `complementary`
 * nommé : un `role="note"` seul reste hors de tout repère (RGAA 9.2).
 */
function ExampleFictionNotice() {
  return (
    <aside
      aria-label="Exemple fictif"
      className="mb-5 max-w-[62ch] text-note font-semibold leading-normal text-warning"
    >
      Exemple fictif : ce bien, son adresse et ses chiffres sont inventés pour illustrer l’analyse.
      Aucune vente réelle ne correspond à cette page.
    </aside>
  );
}

/**
 * Fin de l'exemple, pour un visiteur : le même calcul sur la première fiche ouverte (déblocage
 * automatique, `FIRST_OPENED_SALE_TEXT`).
 */
const EXAMPLE_NEXT_STEPS_TEXT = `Avec un compte gratuit, ce calcul sur une vente réelle : ${FIRST_OPENED_SALE_TEXT}. Sans carte bancaire.`;

/** Fin de l'exemple : la suite est un compte gratuit et le catalogue. */
function ExampleNextSteps() {
  const { user } = useAuth();
  return (
    <section
      aria-labelledby="example-next-title"
      className="on-dark bg-brand-navy-soft px-(--page-gutter) py-16 lg:py-24"
      data-testid="example-next-steps"
    >
      <h2 id="example-next-title" className="title-section">
        Essayez sur une vraie vente
      </h2>
      <p className="mt-5 max-w-[62ch] text-lg leading-relaxed text-ink-soft">
        {user
          ? "Cette analyse est un exemple fictif. Parcourez le catalogue pour ouvrir la fiche d’une vente réelle."
          : EXAMPLE_NEXT_STEPS_TEXT}
      </p>
      <div className="mt-8 flex flex-wrap items-center gap-x-8 gap-y-3">
        {user ? null : (
          <Link
            href={loginPathWithRedirect("/sales", { reason: "exemple" })}
            className={buttonClasses({ variant: "primary", size: "lg" })}
          >
            Créer mon compte gratuit
          </Link>
        )}
        <Link
          href="/sales"
          className={user ? buttonClasses({ variant: "primary", size: "lg" }) : "text-action"}
        >
          Explorer les ventes
        </Link>
      </div>
    </section>
  );
}

/**
 * The example is chosen on the server (`?bien=`), so the page content is part of
 * the HTML sent to crawlers, except the blocks loaded on approach (`WhenNear`); nothing here reads the URL.
 * Ne pas lire le compte ici : un nouveau rendu avant l'hydratation de la fiche (`dynamic`) ferait jeter son HTML
 * serveur (voir `createAuthStore`). Un composant enfant le lit.
 */
export function ExampleSalePage({
  example,
  ceilingChoices,
  adjudicationStatisticsEnabled = false,
}: {
  example: { sale: AuctionSale; marketEstimate: MarketEstimate };
  /** Choix de départ de l'enchère plafond, les mêmes que les chiffres de l'accueil. */
  ceilingChoices?: CeilingUserChoices;
  /** Lu côté serveur (`ADJUDICATION_PRICE_STATISTICS_ENABLED`) : la démo montre l'onglet quand le drapeau est ouvert. */
  adjudicationStatisticsEnabled?: boolean;
}) {
  useEffect(() => {
    trackProductEvent("sample_report_viewed");
  }, []);
  return (
    <>
      {/* L'image d'attente de la vue aérienne vient de api.mapbox.com : connexion préparée tôt. */}
      <MapboxPreconnect />
      <AnalysisSaleDetailView
        topNotice={<ExampleFictionNotice />}
        sale={example.sale}
        marketEstimateOverride={example.marketEstimate}
        returnTo="/"
        backLabel="Retour à l’accueil"
        summaryFooter={<ExampleSummarySignup />}
        publicDemo
        defaultCeilingChoices={ceilingChoices}
        adjudicationStatisticsEnabled={adjudicationStatisticsEnabled}
      />
      <ExampleNextSteps />
      {/* Pour un vrai département : l'exemple est fictif, l'alerte porte sur le catalogue réel. */}
      <DepartmentAlertProposal className="px-(--page-gutter) py-16 lg:py-24" />
    </>
  );
}
