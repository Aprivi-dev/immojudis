"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Heart from "lucide-react/dist/esm/icons/heart.js";
import { toast } from "@/lib/toast";
import { useAuth } from "@/hooks/use-auth";
import {
  fetchFavoriteSales,
  fetchSaleUnlocksOverview,
  fetchSalesAiReviewProjections,
} from "@/lib/client-api";
import type { RemovedFavoriteDossier } from "@/lib/favorites";
import {
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import { userMessage } from "@/lib/user-messages";
import { Badge, Card, PageShell, buttonClasses } from "@/components/ui/primitives";
import { ListingCard } from "@/components/search/SearchResults";
import { FavoriteButton } from "./FavoriteButton";
import { describeDossierContent, restoreRemovedFavorite } from "./favorite-removal";
import { FavoriteDossierLine } from "./FavoriteDossierLine";
import { PastFollowedSales } from "./PastFollowedSales";
import { FavoriteSaleChanges } from "./FavoriteSaleChanges";
import { FavoritePlanning } from "./FavoritePlanning";
import { MonDemarrage } from "./MonDemarrage";
import { WITHDRAWN_FROM_CATALOGUE_LABEL } from "@/lib/catalogue-withdrawn-label";
import { PLAN_LIMITS } from "@/lib/plan-limits";
import * as queryKeys from "@/lib/query-keys";

const NOOP = () => undefined;

export function FavoriteSales() {
  const { user, loading } = useAuth();
  const query = useQuery({
    queryKey: queryKeys.favorites(user?.id),
    queryFn: fetchFavoriteSales,
    enabled: Boolean(user) && !loading,
  });
  const data = user && !loading ? query.data : undefined;
  const isAnalysis = data?.plan.code === "analyse";
  const favoriteSaleIds = useMemo(
    () => data?.favorites.map(({ saleId }) => saleId) ?? [],
    [data?.favorites],
  );
  // La relecture IA vaut là où le compte lit la vente entière, comme sur la fiche : toutes ses ventes
  // en offre Analyse, celles qu'il a débloquées en offre Découverte. Les autres viennent de la vue
  // publique : la route de relecture, qui ne les lit pas, les rendrait toutes « à confirmer ».
  const unlocksQuery = useQuery({
    queryKey: queryKeys.saleUnlocksOverview(user?.id ?? null),
    queryFn: fetchSaleUnlocksOverview,
    enabled: Boolean(user && !loading && data && !isAnalysis && favoriteSaleIds.length),
    staleTime: 60_000,
    retry: false,
  });
  const reviewedSaleIds = useMemo(() => {
    if (isAnalysis) return favoriteSaleIds;
    const unlocked = new Set((unlocksQuery.data?.sales ?? []).map(({ id }) => id));
    return favoriteSaleIds.filter((saleId) => unlocked.has(saleId));
  }, [favoriteSaleIds, isAnalysis, unlocksQuery.data]);
  const aiReviewQuery = useQuery({
    queryKey: queryKeys.favoritesAiReview(user?.id, reviewedSaleIds),
    queryFn: () => fetchSalesAiReviewProjections(reviewedSaleIds),
    enabled: Boolean(user && !loading && reviewedSaleIds.length),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const aiReviewBySaleId = useMemo(() => {
    const grouped: Record<string, AiReviewProjectionReadModel[]> = {};
    for (const projection of aiReviewQuery.data?.projections ?? []) {
      if (!projection.auction_sale_id) continue;
      (grouped[projection.auction_sale_id] ??= []).push(projection);
    }
    return grouped;
  }, [aiReviewQuery.data]);
  const aiReviewStatus: AiReviewRequestStatus =
    !user || loading || !data || favoriteSaleIds.length === 0
      ? "disabled"
      : !isAnalysis && unlocksQuery.isError
        ? "error"
        : !isAnalysis && !unlocksQuery.data
          ? "loading"
          : reviewedSaleIds.length === 0
            ? "disabled"
            : aiReviewQuery.isError
              ? "error"
              : aiReviewQuery.data
                ? "ready"
                : "loading";
  const queryClient = useQueryClient();
  // « Mes favoris » (cartes) ou « Mon planning » (par audience). `#planning` ouvre directement le planning.
  const [view, setView] = useState<"favoris" | "planning">("favoris");
  useEffect(() => {
    if (window.location.hash === "#planning") setView("planning");
  }, []);
  const chooseView = (next: "favoris" | "planning") => {
    setView(next);
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}${next === "planning" ? "#planning" : ""}`,
    );
  };
  const handleFavoriteChange = useCallback(
    (saleId: string, isFavorite: boolean, removed?: RemovedFavoriteDossier | null) => {
      if (isFavorite) return;
      // La suppression a emporté « Mon dossier » : « Annuler » le rétablit avec le favori.
      const restored = describeDossierContent(removed);
      toast("Favori supprimé", {
        // Une description à lire avant de choisir « Annuler » : le toast reste plus longtemps.
        duration: restored ? 10_000 : 5000,
        description: restored ? `« Annuler » rétablit aussi ${restored}.` : undefined,
        action: {
          label: "Annuler",
          onClick: () => {
            restoreRemovedFavorite(saleId, removed)
              // La clé de « Mon dossier » est sous le préfixe `favorites` : rafraîchie avec la liste.
              .then(() =>
                queryClient.invalidateQueries({ queryKey: queryKeys.favorites(user?.id) }),
              )
              .catch((error: unknown) =>
                toast.error(userMessage(error, "Impossible de rétablir ce favori.")),
              );
          },
        },
      });
    },
    [queryClient, user?.id],
  );
  const limit = data?.plan.limit ?? null;

  return (
    <PageShell
      eyebrow="Mon espace"
      title="Mes favoris"
      description={
        <>
          Retrouvez ici les ventes que vous avez ajoutées aux favoris, sur tous vos appareils.
          L’offre Découverte permet {PLAN_LIMITS.decouverte.favoriteSales} favoris ; l’offre Analyse
          n’a pas de limite.
          {limit != null && data ? (
            <>
              {" "}
              <Badge tone="gold">
                {data.favorites.length + (data.unavailableSaleIds?.length ?? 0)} sur {limit}
              </Badge>
            </>
          ) : null}
        </>
      }
      actions={
        <Link href="/sales" className={buttonClasses({ variant: "dark" })}>
          Rechercher d’autres ventes
        </Link>
      }
    >
      <MonDemarrage className="mb-6" />
      {query.isPending || loading ? (
        <p role="status" className="text-ink-soft">
          Chargement de vos favoris…
        </p>
      ) : null}
      {query.isError ? (
        <Card role="alert">
          <p className="font-semibold">Impossible de charger vos favoris pour le moment.</p>
          <p className="mt-1 text-sm text-ink-soft">{userMessage(query.error)}</p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className={buttonClasses({ className: "mt-3" })}
          >
            Réessayer
          </button>
        </Card>
      ) : null}
      {data?.favorites.length === 0 ? (
        <Card className="flex flex-col items-center gap-3 py-12 text-center">
          <Heart className="size-8 text-gold-text" aria-hidden />
          <p className="font-display text-2xl font-semibold">Aucun favori pour le moment</p>
          <p className="max-w-md text-ink-soft">
            Touchez le cœur sur une annonce du catalogue pour la retrouver ici.
          </p>
          <Link href="/sales" className={buttonClasses({ variant: "primary" })}>
            Voir les ventes
          </Link>
        </Card>
      ) : null}
      {data && data.favorites.length > 0 ? (
        <div role="tablist" aria-label="Affichage des favoris" className="mb-5 flex gap-2">
          {(
            [
              ["favoris", "Mes favoris", "favorites-tab", "favorites-panel"],
              ["planning", "Mon planning", "planning-tab", "planning-panel"],
            ] as const
          ).map(([id, label, tabId, panelId]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={tabId}
              aria-selected={view === id}
              aria-controls={panelId}
              onClick={() => chooseView(id)}
              className={`min-h-11 rounded-md px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft ${
                view === id
                  ? "bg-ink-black text-white"
                  : "border border-line bg-white text-brand-navy hover:bg-surface-tint"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {data && data.favorites.length > 0 && view === "planning" ? (
        <FavoritePlanning
          userId={user?.id}
          favorites={data.favorites}
          isAnalysis={isAnalysis}
          aiReviewBySaleId={aiReviewBySaleId}
          aiReviewStatus={aiReviewStatus}
        />
      ) : null}
      {data && data.favorites.length > 0 && view === "favoris" ? (
        <ul
          id="favorites-panel"
          role="tabpanel"
          aria-labelledby="favorites-tab"
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          {data.favorites.map((favorite) => {
            const { saleId, sale } = favorite;
            return (
              <li key={saleId} className="min-w-0">
                <ListingCard
                  sale={sale}
                  returnTo="/favoris"
                  locked={false}
                  analysisLocked={!isAnalysis}
                  active={false}
                  onHover={NOOP}
                  onSelect={NOOP}
                  aiReviewProjections={aiReviewBySaleId[saleId]}
                  aiReviewStatus={aiReviewStatus}
                  favoriteScope={user?.id ?? null}
                  initialFavorite
                  onFavoriteChange={handleFavoriteChange}
                />
                <FavoriteDossierLine favorite={favorite} />
              </li>
            );
          })}
        </ul>
      ) : null}
      {/* Les favoris d'abord ; le suivi des changements (ou sa ligne d'offre) vient après. */}
      {data && data.favorites.length > 0 && view === "favoris" ? (
        <FavoriteSaleChanges
          userId={user?.id}
          favorites={data.favorites}
          isAnalysis={isAnalysis}
          aiReviewBySaleId={aiReviewBySaleId}
          aiReviewStatus={aiReviewStatus}
        />
      ) : null}
      {/* Ventes suivies dont l'audience est passée : instantané gardé 6 mois au plus (point 70). */}
      {view === "favoris" || !data || data.favorites.length === 0 ? <PastFollowedSales /> : null}
      {data?.unavailableSaleIds?.length ? (
        <section className="mt-10">
          <h2 className="font-display text-2xl font-semibold">Annonces retirées du catalogue</h2>
          <p className="mt-1 text-sm text-ink-soft">
            Ces ventes ne sont plus publiées. Retirez-les pour libérer une place de favori.
          </p>
          <ul className="mt-4 grid gap-3">
            {data.unavailableSaleIds.map((saleId) => (
              <li key={saleId}>
                <Card className="flex items-center justify-between gap-3 !py-3">
                  <span>{WITHDRAWN_FROM_CATALOGUE_LABEL}</span>
                  <FavoriteButton saleId={saleId} />
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <p className="mt-10 text-sm text-ink-soft">
        Les favoris n’envoient pas d’email. Pour être prévenu de nouvelles ventes, créez une{" "}
        <Link href="/alertes" className="font-semibold text-gold-text underline">
          alerte
        </Link>
        .
      </p>
    </PageShell>
  );
}
