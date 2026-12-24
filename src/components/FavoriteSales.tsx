"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Heart from "lucide-react/dist/esm/icons/heart.js";
import { toast } from "@/lib/toast";
import { useAuth } from "@/hooks/use-auth";
import { useSaleUnlocks } from "@/hooks/use-sale-unlocks";
import { fetchFavoriteSales, fetchSalesAiReviewProjections } from "@/lib/client-api";
import type { RemovedFavoriteDossier } from "@/lib/favorites";
import {
  aiReviewProjectionsBySaleId,
  saleBlockedFields,
  type AiReviewRequestStatus,
  type SaleReview,
} from "@/lib/ai-review-guard";
import { buildPlanning, plannedSales } from "@/lib/favorite-planning";
import { accountLinksFor, personalTab } from "@/lib/navigation";
import { userMessage } from "@/lib/user-messages";
import { Badge, Button, Card, Notice, PageShell, buttonClasses } from "@/components/ui/primitives";
import { ListingCard } from "@/components/search/SearchResults";
import { FavoriteButton } from "./FavoriteButton";
import { describeDossierContent, restoreRemovedFavorite } from "./favorite-removal";
import { FavoriteDossierLine } from "./FavoriteDossierLine";
import { KeptSaleCard } from "./KeptSaleCard";
import { PastFollowedSales } from "./PastFollowedSales";
import { FavoriteSaleChanges } from "./FavoriteSaleChanges";
import { FavoritePlanning } from "./FavoritePlanning";
import { MonDemarrage } from "./MonDemarrage";
import { WITHDRAWN_FROM_CATALOGUE_LABEL } from "@/lib/catalogue-withdrawn-label";
import { PLAN_LIMITS } from "@/lib/plan-limits";
import * as queryKeys from "@/lib/query-keys";

const NOOP = () => undefined;

/** L'onglet « Mes ventes » : cette page, et les autres pages de l'espace qui suivent des ventes. */
const MY_SALES_TAB = personalTab("investor");

function NothingYet({ title }: { title: string }) {
  return (
    <Card className="flex flex-col items-center gap-3 py-12 text-center">
      <Heart className="size-8 text-gold-text" aria-hidden />
      <p className="font-display text-2xl font-semibold">{title}</p>
      <p className="max-w-md text-ink-soft">
        Touchez le cœur sur une annonce du catalogue pour la retrouver ici.
      </p>
      <Link href="/sales" className={buttonClasses({ variant: "primary" })}>
        Voir les ventes
      </Link>
    </Card>
  );
}

type View = "planning" | "favoris";
const TABS: ReadonlyArray<{ id: View; label: string; tabId: string; panelId: string }> = [
  { id: "planning", label: "Mon planning", tabId: "planning-tab", panelId: "planning-panel" },
  { id: "favoris", label: "Mes favoris", tabId: "favorites-tab", panelId: "favorites-panel" },
];

function SearchMoreLink({ className }: { className: string }) {
  return (
    <Link href="/sales" className={buttonClasses({ variant: "dark", className })}>
      Rechercher d’autres ventes
    </Link>
  );
}

export function FavoriteSales() {
  const { user, loading } = useAuth();
  const query = useQuery({
    queryKey: queryKeys.favorites(user?.id),
    queryFn: fetchFavoriteSales,
    enabled: Boolean(user) && !loading,
  });
  const data = user && !loading ? query.data : undefined;
  const isAnalysis = data?.plan.code === "analyse";
  // Seul un compte gratuit débloque ses ventes une à une ; faux tant que l'offre n'est pas connue.
  const unlocksSales = Boolean(data) && !isAnalysis;
  // La relecture IA vaut là où le compte lit la vente entière, comme sur la fiche : toutes ses ventes
  // en offre Analyse, celles qu'il a débloquées en offre Découverte. Les autres viennent de la vue
  // publique : la route de relecture, qui ne les lit pas, les rendrait toutes « à confirmer ».
  const {
    query: unlocksQuery,
    unlockedIds,
    freeUnlockAvailable,
  } = useSaleUnlocks(user?.id, unlocksSales);
  const unlockedSales = unlocksSales ? unlocksQuery.data?.sales : undefined;
  const reviewedSaleIds = useMemo(
    () => (isAnalysis ? (data?.favorites ?? []).map(({ saleId }) => saleId) : [...unlockedIds]),
    [data?.favorites, isAnalysis, unlockedIds],
  );
  const aiReviewQuery = useQuery({
    queryKey: queryKeys.favoritesAiReview(user?.id, reviewedSaleIds),
    queryFn: () => fetchSalesAiReviewProjections(reviewedSaleIds),
    enabled: Boolean(user && !loading && reviewedSaleIds.length),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const aiReviewBySaleId = useMemo(
    () => aiReviewProjectionsBySaleId(aiReviewQuery.data?.projections),
    [aiReviewQuery.data],
  );
  const aiReviewStatus: AiReviewRequestStatus = !data
    ? "disabled"
    : unlocksSales && unlocksQuery.isError
      ? "error"
      : unlocksSales && !unlocksQuery.data
        ? "loading"
        : reviewedSaleIds.length === 0
          ? "disabled"
          : aiReviewQuery.isError
            ? "error"
            : aiReviewQuery.data
              ? "ready"
              : "loading";
  const queryClient = useQueryClient();
  const [now] = useState(() => new Date());
  const reviewOf = useCallback(
    (saleId: string): SaleReview => ({
      aiReviewProjections: aiReviewBySaleId[saleId],
      aiReviewStatus,
    }),
    [aiReviewBySaleId, aiReviewStatus],
  );
  const sales = useMemo(
    () =>
      plannedSales({
        favorites: data?.favorites ?? [],
        unavailableSaleIds: data?.unavailableSaleIds ?? [],
        unlocked: unlockedSales ?? [],
      }),
    [data?.favorites, data?.unavailableSaleIds, unlockedSales],
  );
  const { postponed, passed } = useMemo(() => {
    const kept = data?.keptSales ?? [];
    return {
      postponed: kept.filter((sale) => sale.postponed),
      passed: kept.filter((sale) => !sale.postponed),
    };
  }, [data?.keptSales]);
  const followed = sales.length + postponed.length;
  const planning = useMemo(
    () =>
      buildPlanning({
        sales,
        now,
        // La relecture de la fiche peut écarter la date : elle n'est alors pas une date sourcée.
        dateBlocked: (saleId) => saleBlockedFields(reviewOf(saleId)).date,
      }),
    [sales, now, reviewOf],
  );

  const checkingDates = aiReviewStatus === "loading";
  // `null` tant que ni la personne, ni l'adresse (`#planning`, `#favoris`), ni les dates lues n'ont choisi l'onglet.
  // Choisi une fois : une vente ajoutée ou retirée ensuite ne change pas d'onglet sous les yeux.
  const [view, setView] = useState<View | null>(null);
  const defaultView: View | null =
    !data || checkingDates
      ? null
      : planning.dated.length > 0 || data.favorites.length === 0
        ? "planning"
        : "favoris";
  useEffect(() => {
    if (view) return;
    const asked = TABS.find(({ id }) => window.location.hash === `#${id}`);
    if (asked) setView(asked.id);
    else if (defaultView) setView(defaultView);
  }, [view, defaultView]);
  /** L'onglet dont le panneau est affiché : aucun pendant la vérification des dates du planning. */
  const shownPanel = view === "planning" && checkingDates ? null : view;
  // Les rubriques arrivent après les données : le navigateur n'a pas pu défiler seul jusqu'à celle
  // que vise l'adresse (`#favorite-changes-title`).
  const viewChosen = view !== null;
  useEffect(() => {
    const target = window.location.hash.slice(1);
    if (viewChosen && target) document.getElementById(target)?.scrollIntoView();
  }, [viewChosen]);
  const chooseView = (next: View) => {
    setView(next);
    // L'onglet reste dans l'adresse : le retour arrière depuis une fiche le rouvre.
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}#${next}`,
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
              .catch((error: unknown) =>
                toast.error(userMessage(error, "Impossible de rétablir ce favori.")),
              )
              // Même après un échec : le favori peut être revenu sans tout son dossier.
              .finally(() => {
                // La clé de « Mon dossier » est sous le préfixe `favorites` : rafraîchie avec la liste.
                void queryClient.invalidateQueries({ queryKey: queryKeys.favorites(user?.id) });
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.favoriteStatus(user?.id, saleId),
                });
              });
          },
        },
      });
    },
    [queryClient, user?.id],
  );
  const limit = data?.plan.limit ?? null;
  // Sans favori, seule la réponse sur les déblocages dit si la page est vide.
  const unlocksPending = unlocksSales && unlocksQuery.isPending;
  const unlocksFailed = unlocksSales && unlocksQuery.isLoadingError;
  const waiting = query.isPending || loading || (followed === 0 && unlocksPending);
  const empty = Boolean(data) && followed === 0 && !unlocksPending && !unlocksFailed;
  const quota =
    data && limit != null ? (
      <>
        {" "}
        <Badge tone="gold">
          {data.favorites.length + (data.unavailableSaleIds?.length ?? 0)} sur {limit}
        </Badge>
      </>
    ) : null;
  const seeAlso = accountLinksFor(data ? isAnalysis : undefined).filter(
    ({ href }) => href !== MY_SALES_TAB.href && MY_SALES_TAB.paths.includes(href),
  );

  return (
    <PageShell
      eyebrow="Mon espace"
      title={MY_SALES_TAB.label}
      description={unlocksSales ? "Vos ventes suivies et débloquées." : "Vos ventes suivies."}
      actions={<SearchMoreLink className="hidden sm:inline-flex" />}
    >
      {waiting ? (
        <p role="status" className="text-ink-soft">
          Chargement de vos ventes…
        </p>
      ) : null}
      {query.isError ? (
        <Card role="alert">
          <p className="font-semibold">Impossible de charger vos ventes pour le moment.</p>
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
      {empty ? (
        <>
          <MonDemarrage className="mb-6" />
          <NothingYet title="Aucune vente suivie pour le moment" />
        </>
      ) : null}
      {unlocksFailed ? (
        <Notice role="alert" tone="danger" className="mb-5">
          <p>Vos ventes débloquées n’ont pas pu être chargées.</p>
          <Button variant="danger" className="mt-3" onClick={() => void unlocksQuery.refetch()}>
            Réessayer
          </Button>
        </Notice>
      ) : null}
      {data && followed > 0 ? (
        <>
          <div role="tablist" aria-label="Affichage de vos ventes" className="mb-5 flex gap-2">
            {TABS.map(({ id, label, tabId, panelId }, index) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={tabId}
                aria-selected={view === id}
                aria-controls={shownPanel === id ? panelId : undefined}
                tabIndex={view === null || view === id ? 0 : -1}
                onClick={() => chooseView(id)}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                  event.preventDefault();
                  // Deux onglets : chaque flèche mène à l'autre.
                  const other = TABS[1 - index];
                  chooseView(other.id);
                  document.getElementById(other.tabId)?.focus();
                }}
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
          {shownPanel === null ? (
            <p role="status" className="text-ink-soft">
              Vérification des dates en cours…
            </p>
          ) : null}
          {shownPanel === "planning" ? (
            <FavoritePlanning planning={planning} postponed={postponed} reviewOf={reviewOf} />
          ) : null}
          {shownPanel === "favoris" ? (
            <div id="favorites-panel" role="tabpanel" aria-labelledby="favorites-tab">
              <h2 className="sr-only">Mes favoris</h2>
              <p className="max-w-2xl text-ink-soft">
                Retrouvez ici les ventes que vous avez ajoutées aux favoris, sur tous vos appareils.
                L’offre Découverte permet {PLAN_LIMITS.decouverte.favoriteSales} favoris ; l’offre
                Analyse n’a pas de limite.
                {quota}
              </p>
              {data.favorites.length + postponed.length === 0 ? (
                <div className="mt-4">
                  <NothingYet title="Aucun favori pour le moment" />
                </div>
              ) : null}
              {data.favorites.length > 0 ? (
                <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {data.favorites.map((favorite) => {
                    const { saleId, sale } = favorite;
                    return (
                      <li key={saleId} className="min-w-0">
                        <ListingCard
                          sale={sale}
                          returnTo="/favoris"
                          locked={false}
                          analysisLocked={!isAnalysis}
                          freeUnlockAvailable={freeUnlockAvailable}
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
              {postponed.length > 0 ? (
                <ul className="mt-4 grid gap-4 lg:grid-cols-2">
                  {postponed.map((sale) => (
                    <li key={sale.saleId} className="min-w-0">
                      <KeptSaleCard sale={sale} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
      {!waiting && !empty ? (
        <>
          <SearchMoreLink className="mt-6 sm:hidden" />
          <MonDemarrage className="mt-8" />
        </>
      ) : null}
      {data && data.favorites.length > 0 ? (
        <FavoriteSaleChanges
          userId={user?.id}
          favorites={data.favorites}
          isAnalysis={isAnalysis}
          aiReviewBySaleId={aiReviewBySaleId}
          aiReviewStatus={aiReviewStatus}
        />
      ) : null}
      {/* Ventes suivies dont la date est passée : encore gardées, puis en instantané 6 mois au plus. */}
      {waiting ? null : <PastFollowedSales kept={passed} />}
      {data?.unavailableSaleIds?.length ? (
        <section className="mt-10">
          <h2 className="font-display text-2xl font-semibold">Annonces retirées du catalogue</h2>
          <p className="mt-1 text-sm text-ink-soft">
            Ces ventes ne sont plus publiées. Retirez-les pour libérer une place de favori.
            {quota}
          </p>
          <ul className="mt-4 grid gap-3">
            {data.unavailableSaleIds.map((saleId) => (
              <li key={saleId}>
                <Card className="flex items-center justify-between gap-3 !py-3">
                  <span>{WITHDRAWN_FROM_CATALOGUE_LABEL}</span>
                  <FavoriteButton saleId={saleId} listed />
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {waiting ? null : (
        <nav aria-labelledby="see-also-title" className="mt-10">
          <h2 id="see-also-title" className="font-display text-2xl font-semibold">
            Voir aussi
          </h2>
          <ul className="mt-1 flex flex-col sm:flex-row sm:flex-wrap sm:gap-x-6">
            {seeAlso.map(({ href, label }) => (
              <li key={href}>
                <Link
                  href={href}
                  className="inline-flex min-h-11 items-center font-semibold text-gold-text underline underline-offset-4"
                >
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <p className="mt-10 text-sm text-ink-soft">
        Pour être prévenu de nouvelles ventes, créez une{" "}
        <Link href="/alertes" className="font-semibold text-gold-text underline">
          alerte
        </Link>
        .
      </p>
    </PageShell>
  );
}
