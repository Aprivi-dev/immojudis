"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { PageShell } from "@/components/PageShell";
import { LoadErrorNotice } from "@/components/LoadErrorNotice";
import { buttonClasses } from "@/components/ui/primitives";
import { useAuth } from "@/hooks/use-auth";
import { useSaleUnlocksOverview } from "@/hooks/use-sale-unlocks";
import {
  aiReviewProjectionsBySaleId,
  saleBlockedFields,
  type AiReviewRequestStatus,
  type SaleBlockedFields,
} from "@/lib/ai-review-guard";
import { fetchSalesAiReviewProjections } from "@/lib/client-api";
import { formatDueDate, formatStartingPrice, summaryDueDate } from "@/lib/format";
import { UNLOCKED_SALES_PATH, saleDetailPath } from "@/lib/navigation";
import { POSTPONED_SALE_LABEL } from "@/lib/postponed-sale";
import { openRowLink } from "@/lib/open-row-link";
import * as queryKeys from "@/lib/query-keys";
import { saleHeading } from "@/lib/sale-heading";
import {
  UNLOCK_CALL_TO_ACTION_LABEL,
  unlockCreditsLine,
  unlockSourceLabel,
  unlockUsageLine,
  type UnlockedSaleSummary,
} from "@/lib/sale-unlocks";

/** Le résumé du serveur ne porte pas la surface : le titre court s'en passe. */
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
  // Une commune retenue n'y laisse pas non plus son département.
  const place = blocked.city
    ? null
    : heading.city && sale.department
      ? `${heading.city} (${sale.department})`
      : (heading.city ?? sale.department);
  const due = summaryDueDate(sale);
  // Date retenue : seul un libellé tiré du statut reste, sans rien dire de la date.
  const over = !blocked.date
    ? sale.overStatus
    : sale.status === "postponed"
      ? POSTPONED_SALE_LABEL
      : ["cancelled", "canceled"].includes(sale.status ?? "")
        ? sale.overStatus
        : null;
  const price = blocked.price ? null : sale.startingPriceEur;
  return (
    <li
      onClick={openRowLink}
      className="grid cursor-pointer gap-x-20 gap-y-3 border-t border-rule px-(--page-gutter) py-7 lg:grid-cols-[1fr_1.25fr] lg:py-9"
    >
      <div>
        <Link
          href={saleDetailPath(sale.id, UNLOCKED_SALES_PATH)}
          data-row-link
          className="title-item underline decoration-1 underline-offset-[6px] hover:decoration-2"
        >
          {heading.text}
        </Link>
        {place ? <p className="mt-2 text-ink-soft">{place}</p> : null}
      </div>
      <div>
        <p className="text-lg">
          {over
            ? `${over} · `
            : !blocked.date && due.date
              ? `${due.closing ? "" : "Vente le "}${formatDueDate(due)} · `
              : ""}
          {price != null && price > 0
            ? `Mise à prix ${formatStartingPrice(price)}`
            : "Mise à prix à confirmer"}
        </p>
        {unlockSourceLabel(sale.source) ? (
          <p className="mt-2 text-ink-soft">{unlockSourceLabel(sale.source)}</p>
        ) : null}
      </div>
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
  const overview = useSaleUnlocksOverview(user?.id, Boolean(user));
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
      breadcrumb={
        <Link href="/compte" className="text-action">
          Retour à Mon compte
        </Link>
      }
      title="Mes ventes débloquées"
      description={
        <>
          <p>
            Elles restent accessibles tant qu’elles sont en ligne sur Immojudis, dans la limite de
            24 mois.
          </p>
          {status && !status.analysisAccess ? (
            <p className="mt-3 font-semibold">{unlockUsageLine(status)}</p>
          ) : null}
          {status && !status.analysisAccess && unlockCreditsLine(status) ? (
            <p data-testid="unlock-credits" className="mt-1 font-semibold">
              {unlockCreditsLine(status)}
            </p>
          ) : null}
        </>
      }
    >
      {overview.isError ? (
        <LoadErrorNotice
          title="Vos ventes débloquées n’ont pas pu être chargées."
          onRetry={() => void overview.refetch()}
          retrying={overview.isFetching}
        />
      ) : overview.isLoading ? (
        <p role="status" className="text-ink-soft">
          Chargement de vos ventes débloquées…
        </p>
      ) : sales.length === 0 ? (
        <div className="border-t border-rule pt-8">
          <p className="max-w-xl text-lg">
            Vous n’avez encore débloqué aucune vente en ligne. Ouvrez une fiche, puis choisissez «{" "}
            {UNLOCK_CALL_TO_ACTION_LABEL} ».
          </p>
          <Link
            href="/sales"
            className={buttonClasses({ variant: "primary", size: "lg", className: "mt-7" })}
          >
            Voir les ventes
          </Link>
        </div>
      ) : (
        <ul className="-mx-(--page-gutter) border-b border-rule" aria-label="Ventes débloquées">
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
