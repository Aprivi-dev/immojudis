"use client";

import Link from "next/link";
import { SaleDetailLink } from "@/components/SaleDetailLink";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PageShell } from "@/components/PageShell";
import { LoadErrorNotice } from "@/components/LoadErrorNotice";
import { PointStrip } from "@/components/PointStrip";
import { Button, Notice, buttonClasses } from "@/components/ui/primitives";
import { useAuth } from "@/hooks/use-auth";
import {
  deleteSaleAnalysisSet,
  disableSaleComparisonShare,
  enableSaleComparisonShare,
  fetchSaleAnalysisSets,
} from "@/lib/client-api";
import {
  formatDate,
  formatDueDate,
  formatPrice,
  formatStartingPrice,
  summaryDueDate,
} from "@/lib/format";
import { counted } from "@/lib/format/counted";
import { userMessage } from "@/lib/user-messages";
import type {
  SaleAnalysisItem,
  SaleAnalysisSet,
  SaleAnalysisSetListResponse,
  SaleComparisonShareResponse,
} from "@/lib/sale-analysis-sets";
import { pointLegend, pointValueFor, type PointGrid } from "@/lib/point-grid";
import * as queryKeys from "@/lib/query-keys";

export function ComparisonsPage() {
  const { user, loading } = useAuth();

  if (loading || !user) return null;
  return <AccountComparisons key={user.id} userId={user.id} />;
}

function AccountComparisons({ userId }: { userId: string }) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.saleAnalysisSets(userId);
  const [shareLinks, setShareLinks] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const query = useQuery({
    queryKey,
    queryFn: () => fetchSaleAnalysisSets(),
    staleTime: 60_000,
    retry: false,
  });

  const shareMutation = useMutation({
    mutationFn: (setId: string) => enableSaleComparisonShare({ setId }),
    onSuccess: async (response, setId) => {
      if (!response.url) {
        setNotice("Le lien de partage n’a pas pu être généré.");
        return;
      }
      setShareLinks((current) => ({ ...current, [setId]: response.url! }));
      const copied = await copyToClipboard(response.url);
      setNotice(copied ? "Lien créé et copié dans le presse-papiers." : "Lien créé.");
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) => setNotice(errorMessage(error, "Partage impossible.")),
  });

  const unshareMutation = useMutation({
    mutationFn: (setId: string) => disableSaleComparisonShare({ setId }),
    onSuccess: async (response, setId) => {
      applyShareResponse(setShareLinks, setId, response);
      setNotice("Lien de partage désactivé.");
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) => setNotice(errorMessage(error, "Désactivation impossible.")),
  });

  const deleteMutation = useMutation({
    mutationFn: (setId: string) => deleteSaleAnalysisSet({ setId }),
    onSuccess: async (_response, setId) => {
      setShareLinks((current) => {
        const next = { ...current };
        delete next[setId];
        return next;
      });
      setNotice("Comparaison supprimée.");
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) => setNotice(errorMessage(error, "Suppression impossible.")),
  });

  const comparisons = query.data?.sets.filter((set) => set.analysis_kind === "comparison") ?? [];
  const busy = shareMutation.isPending || unshareMutation.isPending || deleteMutation.isPending;

  return (
    <PageShell
      title="Mes comparaisons"
      description="Retrouvez les biens que vous avez rapprochés dans le catalogue, consultez le détail de chaque annonce et partagez une comparaison avec un proche, votre avocat ou votre notaire."
      actions={
        <Link href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
          Comparer d’autres biens
        </Link>
      }
    >
      {notice ? (
        <p role="status" className="mb-10 bg-sand px-5 py-4 leading-relaxed">
          {notice}
        </p>
      ) : null}

      {query.isPending ? (
        <p role="status" className="text-ink-soft">
          Chargement de vos comparaisons…
        </p>
      ) : null}

      {query.isError ? (
        <LoadErrorNotice
          title="Comparaisons indisponibles"
          detail={errorMessage(query.error, "Impossible de charger vos comparaisons.")}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : null}

      {query.data && comparisons.length === 0 ? (
        <section aria-live="polite" className="border-t border-rule pt-8">
          <h2 className="title-section">Aucune comparaison enregistrée</h2>
          <p className="mt-4 max-w-xl text-lg leading-relaxed">
            Sélectionnez deux ou trois biens dans le catalogue, puis choisissez « Enregistrer » dans
            le comparateur pour les retrouver ici.
          </p>
          <Link href="/sales" className="text-action mt-4">
            Ouvrir le catalogue
          </Link>
        </section>
      ) : null}

      {query.data && comparisons.length > 0 ? (
        <section aria-label="Comparaisons enregistrées">
          <div className="mb-10 flex flex-wrap items-baseline justify-between gap-x-10 gap-y-3">
            <h2 className="title-section">Vos dossiers de comparaison</h2>
            <p className="text-ink-soft">{comparisonCountLabel(comparisons.length, query.data)}</p>
          </div>
          <div>
            {comparisons.map((set) => (
              <ComparisonFile
                key={set.id}
                set={set}
                busy={busy}
                shareUrl={shareLinks[set.id] ?? null}
                onShare={() => shareMutation.mutate(set.id)}
                onUnshare={() => unshareMutation.mutate(set.id)}
                onDelete={() => {
                  if (window.confirm(`Supprimer « ${set.name} » ?`)) {
                    deleteMutation.mutate(set.id);
                  }
                }}
                onCopy={async () => {
                  const url = shareLinks[set.id];
                  if (!url) return;
                  const copied = await copyToClipboard(url);
                  setNotice(
                    copied
                      ? "Lien copié dans le presse-papiers."
                      : "Copie automatique indisponible.",
                  );
                }}
              />
            ))}
          </div>
        </section>
      ) : null}
    </PageShell>
  );
}

/** Un bien par colonne : ses points se comptent d'un bien à l'autre. */
const PRICE_GRID: PointGrid = { rows: 8, size: 8, gap: 3 };
/** Points du bien le plus cher : ils tiennent dans une colonne, sur un écran large comme au téléphone. */
const PRICE_POINTS = 200;

/** Ce qui se dessine pour un bien : sa mise à prix, puis ce qui la sépare du plafond saisi. */
function drawnAmounts({ sale, user_max_bid_eur: ceiling }: SaleAnalysisItem) {
  const price = (!sale?.withdrawn && sale?.startingPriceEur) || 0;
  return { price, margin: price && ceiling ? Math.max(ceiling - price, 0) : 0 };
}

function ComparisonFile({
  set,
  busy,
  shareUrl,
  onShare,
  onUnshare,
  onDelete,
  onCopy,
}: {
  set: SaleAnalysisSet;
  busy: boolean;
  shareUrl: string | null;
  onShare: () => void;
  onUnshare: () => void;
  onDelete: () => void;
  onCopy: () => void;
}) {
  const titleId = `comparison-${set.id}`;
  const { summary } = set;

  const amounts = set.items.map(drawnAmounts);
  const pointValue = pointValueFor(
    Math.max(0, ...amounts.map(({ price, margin }) => price + margin)),
    PRICE_POINTS,
  );

  return (
    <article aria-labelledby={titleId} className="border-t-2 border-brand-navy pt-7 pb-16 lg:pb-24">
      <div className="grid gap-x-16 gap-y-7 lg:grid-cols-[1fr_1.25fr]">
        <header>
          <h3 id={titleId} className="title-row text-[clamp(28px,2.7vw,42px)]">
            {set.name}
          </h3>
          <p className="mt-3 text-ink-soft">
            Mise à jour le {formatDate(set.updated_at)} · {counted(summary.itemCount, "bien")}
          </p>
          {summary.cities.length ? (
            <p className="mt-1 text-ink-soft">Communes : {summary.cities.join(", ")}</p>
          ) : null}
          {set.sharing.enabled ? (
            <p className="mt-3 font-semibold">
              <span aria-hidden className="mr-2.5 inline-block size-2.5 bg-gold" />
              Lien actif jusqu’au {formatDate(set.sharing.expiresAt)}
            </p>
          ) : null}
        </header>

        <dl className="grid grid-cols-2 content-start gap-x-8 gap-y-6 xl:grid-cols-4">
          <Metric
            label="Mises à prix"
            value={formatStartingPrice(summary.totalStartingPriceEur)}
            note={partialTotalNote(set)}
          />
          {summary.totalUserMaxBidEur == null ? null : (
            <Metric
              label="Plafonds saisis"
              value={formatPrice(summary.totalUserMaxBidEur)}
              note={coverageNote(summary.userMaxBidCount)}
            />
          )}
          {summary.averageInvestmentScore == null ? null : (
            <Metric
              label="Score moyen"
              value={`${summary.averageInvestmentScore}/100`}
              note={coverageNote(summary.scoredItemCount)}
            />
          )}
          {summary.earliestDue ? (
            <Metric
              label="Première échéance"
              value={formatDate(
                summary.earliestDue.date,
                "Date à confirmer",
                summary.earliestDue.timeZone,
              )}
            />
          ) : null}
        </dl>
      </div>

      <ul
        className="mt-10 grid border-y border-rule max-lg:divide-y max-lg:divide-rule lg:auto-cols-fr lg:grid-flow-col lg:grid-rows-[auto_auto] lg:divide-x lg:divide-rule"
        aria-label={`Biens de ${set.name}`}
      >
        {set.items.map((item, index) => (
          <ComparisonItem
            key={item.id}
            item={item}
            amounts={amounts[index]}
            pointValue={pointValue}
          />
        ))}
      </ul>
      {amounts.some(({ price }) => price > 0) ? (
        <p className="mt-3 text-sm text-ink-soft">{pointLegend(pointValue)}.</p>
      ) : null}

      <div className="mt-8 flex flex-wrap items-center gap-x-7 gap-y-3">
        <Button variant="primary" onClick={onShare} disabled={busy}>
          {set.sharing.enabled ? "Générer un nouveau lien" : "Créer un lien de partage"}
        </Button>
        {set.sharing.enabled ? (
          <Button onClick={onUnshare} disabled={busy}>
            Désactiver le lien
          </Button>
        ) : null}
        <Button variant="danger" className="sm:ml-auto" onClick={onDelete} disabled={busy}>
          Supprimer
        </Button>
      </div>

      {shareUrl ? (
        <Notice tone="success" className="mt-6">
          <p className="font-semibold">Lien public prêt à être ouvert</p>
          <div className="mt-3 flex flex-wrap gap-3">
            <a
              href={shareUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClasses({ variant: "primary" })}
            >
              Ouvrir le partage
            </a>
            <Button onClick={onCopy}>Copier le lien</Button>
          </div>
        </Notice>
      ) : set.sharing.enabled ? (
        <p className="mt-4 text-ink-soft">
          Un lien existe déjà. Générez un nouveau lien pour l’ouvrir depuis cet appareil.
        </p>
      ) : null}
    </article>
  );
}

function ComparisonItem({
  item,
  amounts: { price, margin },
  pointValue,
}: {
  item: SaleAnalysisItem;
  amounts: ReturnType<typeof drawnAmounts>;
  pointValue: number;
}) {
  const sale = item.sale;
  const due = sale && summaryDueDate(sale);
  const saleLabel = sale
    ? [sale.title, [sale.city, sale.department].filter(Boolean).join(" · ")]
        .filter(Boolean)
        .join(" — ")
    : "Annonce indisponible";

  return (
    <li className="grid min-w-0 content-start gap-y-6 py-7 lg:row-span-2 lg:grid-rows-subgrid lg:px-8 lg:first:pl-0 lg:last:pr-0">
      <div>
        {sale && !sale.withdrawn ? (
          <SaleDetailLink
            saleId={sale.id}
            returnTo="/comparaisons"
            className="title-row underline-offset-[5px] hover:underline"
          >
            {saleLabel}
          </SaleDetailLink>
        ) : (
          <p className="title-row text-ink-soft">{saleLabel}</p>
        )}
        {sale ? (
          <p className="mt-2 text-ink-soft">
            {sale.status ??
              (due?.date
                ? `${due.closing ? "" : "Audience : "}${formatDueDate(due)}`
                : "Audience à confirmer")}
          </p>
        ) : null}
      </div>
      <div>
        {price > 0 ? (
          <PointStrip
            segments={[
              { points: price / pointValue },
              { points: margin / pointValue, className: "text-(--gold)" },
            ]}
            grid={PRICE_GRID}
            className="mb-4 h-auto max-w-full"
          />
        ) : null}
        {sale ? (
          <p className="font-semibold">
            Mise à prix : {formatStartingPrice(sale.startingPriceEur)}
          </p>
        ) : null}
        {item.user_max_bid_eur != null ? (
          <p className="mt-1 font-semibold">
            {margin > 0 ? (
              <span aria-hidden className="mr-2 inline-block size-2.5 bg-gold" />
            ) : null}
            Plafond : {formatPrice(item.user_max_bid_eur)}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/**
 * Un total de mises à prix qui n'additionne pas tous les biens le dit : il ne passe pas pour complet. La
 * raison est donnée quand les annonces retirées sont les seules à manquer.
 */
function partialTotalNote({ summary, items }: SaleAnalysisSet): string | null {
  if (summary.totalStartingPriceEur == null || summary.pricedItemCount >= summary.itemCount) {
    return null;
  }
  const priced = summary.pricedItemCount;
  const withdrawn = items.filter(({ sale }) => sale?.withdrawn).length;
  if (withdrawn === summary.itemCount - priced) {
    return withdrawn > 1
      ? `Sans les ${withdrawn} annonces retirées du catalogue`
      : "Sans l’annonce retirée du catalogue";
  }
  return `Total partiel : ${priced} bien${priced > 1 ? "s" : ""} sur ${summary.itemCount}`;
}

/** Nombre de biens sur lesquels porte un chiffre ; rien sans aucun bien. */
function coverageNote(count: number): string | null {
  return count > 0 ? `Sur ${count} bien${count > 1 ? "s" : ""}` : null;
}

function Metric({ label, value, note }: { label: string; value: string; note?: string | null }) {
  return (
    <div>
      <dt className="text-sm font-semibold">{label}</dt>
      <dd className="figure mt-1.5 text-[1.75rem] leading-tight">{value}</dd>
      {note ? <dd className="mt-1 text-sm text-ink-soft">{note}</dd> : null}
    </div>
  );
}

function comparisonCountLabel(count: number, data: SaleAnalysisSetListResponse) {
  const countText = `${count} comparaison${count > 1 ? "s" : ""}`;
  if (data.limit == null) return `${countText} enregistrée${count > 1 ? "s" : ""}`;
  return `${countText} sur ${data.limit} disponible${data.limit > 1 ? "s" : ""}`;
}

function errorMessage(error: unknown, fallback: string) {
  return userMessage(error, fallback);
}

function applyShareResponse(
  setShareLinks: React.Dispatch<React.SetStateAction<Record<string, string>>>,
  setId: string,
  response: SaleComparisonShareResponse,
) {
  if (response.url) {
    setShareLinks((current) => ({ ...current, [setId]: response.url! }));
    return;
  }
  setShareLinks((current) => {
    const next = { ...current };
    delete next[setId];
    return next;
  });
}

async function copyToClipboard(value: string) {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}
