import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SaleComparisonTable } from "@/components/search/SaleComparisonTable";
import { PageShell } from "@/components/PageShell";
import { buttonClasses } from "@/components/ui/primitives";
import { formatDate } from "@/lib/format";
import { getSharedSaleComparison } from "@/lib/sale-analysis-sets";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Comparaison partagée",
  description: "Comparaison de biens issue du catalogue Immojudis.",
  robots: { index: false, follow: false },
};

export default async function SharedSaleComparisonPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const comparison = await getSharedSaleComparison(token).catch(() => null);
  if (!comparison) notFound();

  return (
    <PageShell
      title={comparison.name}
      description={<p className="font-semibold">Comparaison partagée Immojudis</p>}
      meta={
        <>
          Mise à jour le {formatDate(comparison.updatedAt)}. Lien valable jusqu’au{" "}
          {formatDate(comparison.expiresAt)}.
        </>
      }
    >
      <div className="-mx-(--page-gutter) border-y border-rule bg-surface [--table-gutter:var(--page-gutter)]">
        {comparison.withdrawnCount > 0 ? (
          <p
            role="status"
            data-testid="withdrawn-sales-notice"
            className="bg-warning-tint px-(--page-gutter) py-4"
          >
            {comparison.withdrawnCount === 1
              ? "1 vente retirée du catalogue depuis le partage de cette comparaison."
              : `${comparison.withdrawnCount} ventes retirées du catalogue depuis le partage de cette comparaison.`}
          </p>
        ) : null}

        {/* « Retour à la comparaison » sur la fiche : `saleDetailPath` ne garde qu'un jeton valide. */}
        <SaleComparisonTable
          items={comparison.items}
          returnTo={`/comparaisons/${token}`}
          viewer={{ kind: "shared" }}
        />
      </div>

      <div className="mt-14 grid gap-x-20 gap-y-8 lg:mt-20 lg:grid-cols-[1.25fr_1fr]">
        <p className="max-w-[78ch] leading-relaxed text-ink-soft">
          Vérifiez les pièces officielles et la disponibilité des biens avant toute décision.
        </p>
        <div>
          <a href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
            Voir les ventes
          </a>
          <Link href="/annonce-exemple" className="text-action mt-4 flex w-fit">
            Voir une fiche exemple
          </Link>
        </div>
      </div>
    </PageShell>
  );
}
