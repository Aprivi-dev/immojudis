"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Button, Card, Notice, PageShell } from "@/components/ui/primitives";
import { useAuth } from "@/hooks/use-auth";
import {
  aiReviewProjectionsBySaleId,
  saleBlockedFields,
  type AiReviewRequestStatus,
  type SaleBlockedFields,
} from "@/lib/ai-review-guard";
import { fetchSaleUnlocksOverview, fetchSalesAiReviewProjections } from "@/lib/client-api";
import { formatDate, formatStartingPrice, propertyTypeLabel } from "@/lib/format";
import { UNLOCKED_SALES_PATH, saleDetailPath } from "@/lib/navigation";
import * as queryKeys from "@/lib/query-keys";
import { saleHeading } from "@/lib/sale-heading";
import {
  UNLOCK_CALL_TO_ACTION_LABEL,
  unlockCreditsLine,
  unlockSourceLabel,
  unlockUsageLine,
  type UnlockedSaleSummary,
} from "@/lib/sale-unlocks";

/** Type et lieu de la vente, sans ce que la relecture retient. */
function saleLine(sale: UnlockedSaleSummary, blocked: SaleBlockedFields): string {
  const place = blocked.city ? "" : [sale.city, sale.department].filter(Boolean).join(" · ");
  const type = sale.propertyType && !blocked.type ? propertyTypeLabel(sale.propertyType) : null;
  return [type, place].filter(Boolean).join(" à ");
}

/**
 * Une vente débloquée : son titre court (le résumé du serveur ne porte pas la surface), son type,
 * son lieu, sa date et sa mise à prix, sans ce que la relecture IA retient.
 */
function UnlockedSaleItem({
  sale,
  blocked,
}: {
  sale: UnlockedSaleSummary;
  blocked: SaleBlockedFields;
}) {
  const heading = saleHeading(
    { property_type: sale.propertyType, city: sale.city, app_surface_m2: null },
    blocked,
  );
  const date = blocked.date ? null : sale.saleDate;
  const price = blocked.price ? null : sale.startingPriceEur;
  return (
    <li className="rounded-xl border border-border bg-card p-4">
      <Link
        href={saleDetailPath(sale.id, UNLOCKED_SALES_PATH)}
        className="font-semibold text-foreground underline underline-offset-4"
      >
        {heading.text}
      </Link>
      <p className="mt-1 text-sm text-muted-foreground">{saleLine(sale, blocked) || "—"}</p>
      <p className="mt-1 text-sm text-muted-foreground">
        {date ? `Vente le ${formatDate(date)} · ` : ""}
        {price != null && price > 0
          ? `Mise à prix ${formatStartingPrice(price)}`
          : "Mise à prix à confirmer"}
      </p>
      {unlockSourceLabel(sale.source) ? (
        <p className="mt-1 text-sm text-muted-foreground">{unlockSourceLabel(sale.source)}</p>
      ) : null}
    </li>
  );
}

/**
 * « Mes ventes débloquées » : les ventes que ce compte a débloquées et qui sont toujours en ligne,
 * avec l'état du déblocage du compte gratuit. Un déblocage reste valable tant que la vente est en
 * ligne, dans la limite de 24 mois.
 */
export function UnlockedSalesPage() {
  const { user } = useAuth();
  const overview = useQuery({
    queryKey: queryKeys.saleUnlocksOverview(user?.id ?? null),
    queryFn: fetchSaleUnlocksOverview,
    enabled: Boolean(user),
    staleTime: 60_000,
    retry: false,
  });
  const status = overview.data?.status;
  const sales = useMemo(() => overview.data?.sales ?? [], [overview.data]);
  const saleIds = useMemo(() => sales.map(({ id }) => id), [sales]);
  // Ces ventes sont lues entières (déblocage) : la relecture IA s'y applique, comme sur leur fiche.
  const review = useQuery({
    queryKey: queryKeys.salesAiReview(user?.id ?? null, saleIds),
    queryFn: () => fetchSalesAiReviewProjections(saleIds),
    enabled: Boolean(user && saleIds.length),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const aiReviewBySaleId = useMemo(
    () => aiReviewProjectionsBySaleId(review.data?.projections),
    [review.data],
  );
  const aiReviewStatus: AiReviewRequestStatus =
    !user || saleIds.length === 0
      ? "disabled"
      : review.isError
        ? "error"
        : review.data
          ? "ready"
          : "loading";

  return (
    <PageShell
      width="narrow"
      breadcrumb={
        <Link
          href="/compte"
          className="mb-2 inline-flex min-h-11 items-center text-sm font-semibold text-gold-text underline underline-offset-4"
        >
          Retour à Mon compte
        </Link>
      }
      eyebrow="Mon espace"
      title="Mes ventes débloquées"
      description={
        <>
          <p>
            Les ventes dont vous avez ouvert le détail en les débloquant. Elles restent accessibles
            tant qu’elles sont en ligne sur Immojudis, dans la limite de 24 mois.
          </p>
          {status && !status.analysisAccess ? (
            <p className="mt-3 text-sm font-medium text-brand-navy">{unlockUsageLine(status)}</p>
          ) : null}
          {status && !status.analysisAccess && unlockCreditsLine(status) ? (
            <p data-testid="unlock-credits" className="mt-1 text-sm font-medium text-brand-navy">
              {unlockCreditsLine(status)}
            </p>
          ) : null}
        </>
      }
    >
      {overview.isError ? (
        <Notice role="alert" tone="danger">
          <p>Vos ventes débloquées n’ont pas pu être chargées.</p>
          <Button
            variant="danger"
            className="mt-3"
            onClick={() => void overview.refetch()}
            disabled={overview.isFetching}
          >
            Réessayer
          </Button>
        </Notice>
      ) : overview.isLoading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Chargement de vos ventes débloquées…
        </p>
      ) : sales.length === 0 ? (
        <Card className="text-sm">
          <p className="text-muted-foreground">
            Vous n’avez encore débloqué aucune vente en ligne. Ouvrez une fiche, puis choisissez «{" "}
            {UNLOCK_CALL_TO_ACTION_LABEL} ».
          </p>
          <Link
            href="/sales"
            className="mt-3 inline-flex min-h-11 items-center font-semibold text-gold-text underline underline-offset-4"
          >
            Explorer les ventes
          </Link>
        </Card>
      ) : (
        <ul className="grid gap-3" aria-label="Ventes débloquées">
          {sales.map((sale) => (
            <UnlockedSaleItem
              key={sale.id}
              sale={sale}
              blocked={saleBlockedFields({
                aiReviewProjections: aiReviewBySaleId[sale.id],
                aiReviewStatus,
              })}
            />
          ))}
        </ul>
      )}
    </PageShell>
  );
}
