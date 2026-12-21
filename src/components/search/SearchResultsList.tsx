import type * as React from "react";
import { type ComponentProps, useMemo } from "react";
import dynamic from "next/dynamic";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { getSupabase } from "@/integrations/supabase/lazy";
import { fetchSaleUnlocksOverview } from "@/lib/client-api";
import { propertyImages } from "@/lib/sale-media";
import type { AuctionSale } from "@/lib/types";
import { MAX_COMPARED_SALES } from "@/lib/search/sale-comparison";
import type { DescribedSaleChange } from "@/lib/sale-change-display";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import * as queryKeys from "@/lib/query-keys";
import type { CompactLayout } from "./CompactResults";
import type { TableSortProps } from "./SearchResultsTable";
import type { ActiveFilterChip } from "./active-filter-chips";
import { ErrorState, NoResultsState } from "./SearchFilters";
import { LaunchOfferListBanner } from "./LaunchOfferListBanner";
import { LaunchOfferTrialEnd } from "./LaunchOfferTrialEnd";
import { TrialEndedOfferNote } from "./TrialEndedOfferNote";
import { SearchResultsSkeleton } from "./SearchResultsSkeleton";
import type { FollowedSaleDossier } from "./use-followed-sales";
import { CompactFavoriteButton, ListingCard } from "./SearchResults";
import { pepiteFlags } from "./listing-text";

/**
 * Les vues compactes (tableau sur écran large, liste dense en dessous, agenda) ne servent qu'à qui
 * les choisit (`?view=list`, `?view=agenda`) : un seul module, chargé à la demande, hors du
 * JavaScript initial de /sales. Le serveur rend la liste dense (il ne connaît pas la largeur de
 * l'écran) ; le tableau la remplace après l'hydratation sur écran large. Déclaré ici et non dans `SearchResults.tsx` : /favoris importe
 * `ListingCard` de ce dernier, et un module chargé à la demande depuis un fichier que plusieurs pages
 * importent est recopié pour chacune (voir le piège noté dans `scripts/check-build-budgets.mjs`).
 */
const CompactResults = dynamic(() => import("./CompactResults").then((mod) => mod.CompactResults), {
  loading: () => (
    <div
      aria-hidden="true"
      data-testid="compact-results-loading"
      className="h-96 animate-pulse rounded-lg border border-line-soft bg-white motion-reduce:animate-none"
    />
  ),
});

/**
 * Nombre de cartes dont l'image est chargée en priorité haute (`fetchpriority="high"`, hors
 * chargement différé). Une seule : sur mobile la deuxième carte est sous la ligne de flottaison,
 * et une seconde image prioritaire (33 Ko) ralentit celle de l'élément principal (LCP).
 */
const EAGER_IMAGE_COUNT = 1;

/**
 * Rang de la carte dont l'image est prioritaire (chargée tout de suite, `fetchPriority="high"`) :
 * la première qui a une photo, pas forcément la carte 0, qui peut n'avoir qu'une case neutre et
 * perdrait le seul rang prioritaire. Aucune photo dans la liste : la carte 0, comme avant.
 */
function eagerImageIndex(sales: readonly Pick<AuctionSale, "media">[]): number {
  const withPhoto = sales.findIndex((sale) => propertyImages(sale.media).length > 0);
  return withPhoto === -1 ? 0 : withPhoto;
}

/** La ligne sous le titre d'une vente (carte ou tableau), d'après ce que la liste en a chargé. */
export type ExcludedNoteFor = (
  sale: AuctionSale,
  projections: readonly AiReviewProjectionReadModel[] | undefined,
  reviewStatus: AiReviewRequestStatus,
) => string | null;

export function SearchResultsList({
  sales,
  sponsoredPlacement,
  returnTo,
  locked,
  analysisLocked,
  isLoading,
  error,
  onRetry,
  selectedSaleId,
  hoveredSaleId,
  onHover,
  onSelect,
  comparedSaleIds,
  comparisonDisabled,
  onToggleComparison,
  aiReviewBySaleId,
  aiReviewStatus = "disabled",
  excludedNoteFor,
  activeFilters,
  onRemoveFilter,
  onResetFilters,
  onShowFrance,
  hideEmptyState = false,
  view = "cards",
  pepiteSaleIds,
  pepiteExposedSaleIds,
  pepiteEmpty,
  emptyAlertAction,
  dossierBySaleId,
  lastChangeBySaleId,
  sort,
  onSortChange,
}: TableSortProps & {
  /** Abonné de l'offre Analyse : « Mon dossier » des ventes suivies (cartes et colonne du tableau). */
  dossierBySaleId?: ReadonlyMap<string, FollowedSaleDossier>;
  /** Abonné de l'offre Analyse : dernier changement de chaque vente suivie. */
  lastChangeBySaleId?: ReadonlyMap<string, DescribedSaleChange>;
  sales: AuctionSale[];
  sponsoredPlacement?: React.ReactNode;
  returnTo: string;
  locked: boolean;
  analysisLocked: boolean;
  isLoading: boolean;
  error: Error | null;
  onRetry?: () => void;
  selectedSaleId: string | null;
  hoveredSaleId: string | null;
  onHover: (saleId: string | null) => void;
  onSelect: (saleId: string | null) => void;
  comparedSaleIds: string[];
  comparisonDisabled: boolean;
  onToggleComparison: (sale: AuctionSale) => void;
  aiReviewBySaleId?: Readonly<Record<string, readonly AiReviewProjectionReadModel[]>>;
  aiReviewStatus?: AiReviewRequestStatus;
  /** Compte Analyse avec des points à écarter : la ligne « Contraire à vos choix : … » d'une vente. */
  excludedNoteFor?: ExcludedNoteFor;
  /** Critères actifs, affichés en puces retirables quand la recherche ne donne rien. */
  activeFilters?: ActiveFilterChip[];
  onRemoveFilter?: (filter: ActiveFilterChip) => void;
  onResetFilters?: () => void;
  onShowFrance?: () => void;
  /** Page au-delà de la dernière : c'est la pagination qui l'explique, pas les critères. */
  hideEmptyState?: boolean;
  /**
   * Les mêmes annonces en cartes, en tableau (écran large), en liste dense (mobile) ou en agenda (ses
   * groupes, calculés par la page : la fiche suit cet ordre).
   */
  view?: "cards" | CompactLayout;
  /** Pépites publiables (liste publique lue une fois par page) : pastille sur la carte et le tableau. */
  pepiteSaleIds?: ReadonlySet<string>;
  /** Parmi les pépites, celles dont le bien est dans le périmètre d'un PPRi (mention courte). */
  pepiteExposedSaleIds?: ReadonlySet<string>;
  /** Actions de l'état vide quand « Pépites seulement » est actif (voir `NoResultsState`). */
  pepiteEmpty?: ComponentProps<typeof NoResultsState>["pepite"];
  /** « Me prévenir des prochaines ventes ici » dans l'état vide (voir `NoResultsState`). */
  emptyAlertAction?: React.ReactNode;
}) {
  const { user, loading: authLoading } = useAuth();
  const saleIds = useMemo(() => sales.map(({ id }) => id), [sales]);
  const firstEagerIndex = useMemo(() => eagerImageIndex(sales), [sales]);
  const favoriteQueryIds = useMemo(() => [...saleIds].sort(), [saleIds]);
  const favoriteQuery = useQuery({
    queryKey: queryKeys.searchFavoriteStatus(user?.id ?? null, favoriteQueryIds),
    queryFn: async () => {
      const { data, error } = await (await getSupabase())
        .from("user_favorites")
        .select("sale_id")
        .eq("user_id", user!.id)
        .in("sale_id", saleIds);
      if (error) throw error;
      return data.map(({ sale_id }) => sale_id);
    },
    enabled: Boolean(user && !authLoading && !isLoading && !locked && saleIds.length),
    staleTime: 60_000,
    retry: false,
  });
  const favoriteIds = useMemo(() => new Set(favoriteQuery.data ?? []), [favoriteQuery.data]);
  // « déblocage du compte gratuit » : un compte Découverte voit lesquelles de ces ventes il a
  // débloquées, et sa ligne d'accès dit si son déblocage reste disponible. Sans réponse (erreur, base
  // sans le déblocage) : ni pastille, ni promesse.
  const unlocksQuery = useQuery({
    queryKey: queryKeys.saleUnlocksOverview(user?.id ?? null),
    queryFn: fetchSaleUnlocksOverview,
    enabled: Boolean(user && !authLoading && !isLoading && !locked && analysisLocked),
    staleTime: 60_000,
    retry: false,
  });
  const unlockedIds = useMemo(
    () => new Set((unlocksQuery.data?.sales ?? []).map(({ id }) => id)),
    [unlocksQuery.data],
  );
  const freeUnlockAvailable =
    unlocksQuery.isSuccess && (unlocksQuery.data.status.remaining ?? 0) > 0;
  const favoriteScope = user?.id ?? null;
  // Compte reconnu sur la liste publique conservée pendant la vérification de ses droits : les
  // cartes ne lui promettent pas un « compte gratuit » qu'il a déjà.
  const verifying = Boolean(user) && locked;

  return (
    <div className="pb-24 lg:pb-6">
      <LaunchOfferListBanner />
      <LaunchOfferTrialEnd />
      <TrialEndedOfferNote />
      {error ? <ErrorState error={error} onRetry={onRetry} /> : null}

      {/* Les titres des cartes sont des h3 : sans h2 devant eux, la page saute du h1 au h3. */}
      {isLoading || sales.length > 0 ? <h2 className="sr-only">Résultats</h2> : null}

      {!isLoading && sales.length === 0 && !error && !hideEmptyState ? (
        <NoResultsState
          filters={activeFilters}
          onRemoveFilter={onRemoveFilter}
          onReset={onResetFilters}
          onShowFrance={onShowFrance}
          alertAction={emptyAlertAction}
          pepite={
            activeFilters?.some((filter) => filter.key === "pepite") ? pepiteEmpty : undefined
          }
        />
      ) : null}

      {view !== "cards" ? (
        <CompactResults
          layout={view}
          sales={sales}
          returnTo={returnTo}
          locked={locked}
          analysisLocked={analysisLocked}
          verifying={verifying}
          isLoading={isLoading}
          selectedSaleId={selectedSaleId}
          hoveredSaleId={hoveredSaleId}
          onHover={onHover}
          onSelect={onSelect}
          unlockedIds={unlockedIds}
          freeUnlockAvailable={freeUnlockAvailable}
          pepiteSaleIds={pepiteSaleIds}
          pepiteExposedSaleIds={pepiteExposedSaleIds}
          aiReviewBySaleId={aiReviewBySaleId}
          aiReviewStatus={aiReviewStatus}
          excludedNoteFor={excludedNoteFor}
          favoriteIds={favoriteIds}
          favoriteScope={favoriteScope}
          FavoriteButton={CompactFavoriteButton}
          dossierBySaleId={dossierBySaleId}
          sort={sort}
          onSortChange={onSortChange}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 min-[600px]:grid-cols-2">
          {isLoading
            ? Array.from({ length: 8 }).map((_, index) => <SearchResultsSkeleton key={index} />)
            : sales.map((sale, index) => (
                <ListingCard
                  key={sale.id}
                  sale={sale}
                  returnTo={returnTo}
                  eagerImage={
                    index >= firstEagerIndex && index < firstEagerIndex + EAGER_IMAGE_COUNT
                  }
                  locked={locked}
                  verifying={verifying}
                  analysisLocked={analysisLocked}
                  active={selectedSaleId === sale.id || hoveredSaleId === sale.id}
                  onHover={onHover}
                  onSelect={onSelect}
                  comparisonSelected={comparedSaleIds.includes(sale.id)}
                  comparisonDisabled={
                    comparisonDisabled ||
                    (comparedSaleIds.length >= MAX_COMPARED_SALES &&
                      !comparedSaleIds.includes(sale.id))
                  }
                  onToggleComparison={onToggleComparison}
                  aiReviewProjections={aiReviewBySaleId?.[sale.id]}
                  aiReviewStatus={aiReviewStatus}
                  excludedNote={excludedNoteFor?.(
                    sale,
                    aiReviewBySaleId?.[sale.id],
                    aiReviewStatus,
                  )}
                  favoriteScope={favoriteScope}
                  initialFavorite={favoriteIds.has(sale.id)}
                  unlocked={unlockedIds.has(sale.id)}
                  freeUnlockAvailable={freeUnlockAvailable}
                  {...pepiteFlags(sale.id, pepiteSaleIds, pepiteExposedSaleIds)}
                  // Une vente suivie : le cœur de la carte le dit, la ligne « Mon dossier » aussi.
                  // Retirée des favoris depuis la carte, elle n'a plus de dossier.
                  dossier={
                    favoriteIds.has(sale.id) || !favoriteQuery.isSuccess
                      ? (dossierBySaleId?.get(sale.id) ?? null)
                      : null
                  }
                  lastChange={lastChangeBySaleId?.get(sale.id) ?? null}
                />
              ))}
        </div>
      )}
      {/* Encart sponsorisé en fin de liste, jamais entre deux annonces ; l'appelant ne le fournit
          que pour la première page. */}
      {!isLoading && sales.length >= 4 && sponsoredPlacement ? (
        <div className="mt-4">{sponsoredPlacement}</div>
      ) : null}
    </div>
  );
}
