"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { AuthConnectionBanner } from "@/components/AuthConnectionBanner";
import { SiteHeader } from "@/components/SiteHeader";
import { useAccessPlanQuery } from "@/hooks/use-access-plan";
import { useAuth } from "@/hooks/use-auth";
import { useMediaQuery } from "@/hooks/use-media-query";
import { ALERT_ADDRESS_UNLOCATED_TEXT, useCreateAlert } from "@/hooks/use-create-alert";
import { useSaleComparison } from "@/hooks/use-sale-comparison";
import { useRouter } from "next/navigation";
import { usePublicPathname } from "@/hooks/use-public-pathname";
import { exportSalesCsv } from "@/lib/client-api";
import { downloadBlob } from "@/lib/download-blob";
import { applyPhotoMirrors, isPhotoMirrorEnabled, mirrorsFromSales } from "@/lib/photo-mirror";
import type { AuctionSale, SaleMediaMirror } from "@/lib/types";
import {
  SALES_PAGINATION_ID,
  SALES_RESULTS_ID,
  loginPathWithRedirect,
  pathWithSearch,
} from "@/lib/navigation";
import { withAlertRequest, withoutAlertRequest } from "@/lib/alert-request";
import type { GeoPoint } from "@/lib/geo";
import { geocodeAddress } from "@/lib/geocoding";
import type { AiReviewRequestStatus } from "@/lib/ai-review-guard";
import { countActiveSearchFilters } from "@/lib/search/active-search-filters";
import { countAlertableSearchFilters, unfollowedAlertNote } from "@/lib/search/alert-criteria";
import {
  DEFAULT_SEARCH_LIMIT,
  applyClientSearchFilters,
  hasCoordinates,
  sortClientSearchResults,
  visibleSearchSort,
} from "@/lib/search/search-filters";
import {
  effectiveResultsView,
  keepCurrentResultsView,
  resultsViewAddress,
  resultsViewOf,
  withResultsView,
  type ResultsView,
} from "@/lib/search/results-view";
import { areMapViewportsClose } from "@/lib/search/map-viewport-results";
import {
  ANONYMOUS_PREVIEW_SCOPE,
  catalogPlaceholder,
  salesSearchCountQueryKey,
  salesSearchQueryKey,
} from "@/lib/search/catalog-placeholder";
import {
  AGENDA_VIEW,
  canonicalSalesQuery,
  mergeSalesSearch,
  sortImposedByView,
  salesSearchSignature,
  salesSearchToUrlRecord,
  stableUrlRecord,
  type SalesSearchParams,
  type SalesSearchUrlRecord,
  type SearchSortKey,
} from "@/lib/search/search-url-state";
import { parisDateKey } from "@/lib/paris-time";
import { upcomingWeekScope } from "@/lib/search/sales-week";
import { rememberSearchTrail } from "@/lib/search/search-trail";
import { agendaSales, salesAgenda } from "@/lib/search/sales-agenda";
import { isOutOfRangeSearchError } from "@/lib/search/search-errors";
import {
  fetchPepiteFloodExposedIds,
  fetchPepiteSaleIds,
  pepitesActive as hasPepites,
} from "@/lib/search/pepite-filter";
import {
  fetchSearchCount,
  fetchSearchHiddenCount,
  fetchSearchMapResults,
  fetchSearchPhotoMirrors,
  fetchSearchResults,
  type SearchRowFilter,
} from "@/lib/search/search-service";
import { WHOLE_SEARCH_REFRESH_MS } from "@/lib/search/search-freshness";
import type { MapViewportChange } from "./MapPanel";
import { FiltersLoadingFallback } from "./FiltersLoadingFallback";
import { SearchPagination, searchTotalPages } from "./SearchPagination";
import { scrollToSaleCard } from "./scroll-to-sale-card";
import { DESKTOP_MAP_ZONE_ID, DesktopMapZone } from "./DesktopMapZone";
import { useExcludedPointsSearch } from "./ExcludedPointsSearchLazy";
import { LazyMapPanel } from "./LazyMapPanel";
import { preloadMapModules } from "./preload-map";
import { useRestoreSaleCard } from "./use-restore-sale-card";
import { keepAlertRequest, useAlertRequest } from "./use-alert-request";
import { useCompareFromAddress } from "./use-compare-from-address";
import { useFirstGestureStart } from "./use-first-gesture-start";
import { useLocationCenter } from "./use-location-center";
import { useMobileMap } from "./use-mobile-map";
import { usePageWindow } from "./use-page-window";
import { rewriteAddress, usePageQuery } from "./page-address";
import { usePendingWrite, usePlaceholderAfterClick } from "./use-pending-write";
import { useViewportWrite } from "./use-viewport-write";
import { MobileMapBand } from "./MapPreview";
import { MobileMapDialog } from "./MobileMapDialog";
import {
  LEAVE_MAP_SEARCH,
  WHOLE_FRANCE_PATCH,
  activeFilterChips,
  hasGeographicFilter,
  placeChanged,
} from "./active-filter-chips";
import { Footer, MobileMapToggle } from "./SearchFilters";
import {
  CsvExportButton,
  FREE_ALERT_LIMIT,
  LayoutToggle,
  ResultsSummary,
  ResultsViewToggle,
  SaveSearchButton,
  SearchHeader,
  SortDropdown,
  type SaveSearchOptions,
} from "./SearchHeader";
import { ResultsHelp } from "./ResultsHelp";
import { SalesCatalogueHead } from "./SalesCatalogueHead";
import { LIST_INSET_CLASSES } from "./list-classes";
import { SearchResultsList } from "./SearchResultsList";
import {
  FEW_RESULTS_ALERT_THRESHOLD,
  RequestedAlertPrompt,
  SectorAlertPrompt,
} from "./SectorAlertPrompt";
import { useSearchAccountData, useSearchStatisticsData } from "./use-search-account-data";
import { SaleComparisonBar } from "./SaleComparisonBar";
import type { FollowedCardData } from "./FollowedSalesSummary";
import {
  SearchDraft,
  draftToSearch,
  emptySearchDraft,
  historyModeForDraftChange,
  searchToDraft,
  type HistoryMode,
} from "./search-page-state";
import { trackProductEvent } from "@/lib/product-events";
import { userMessage } from "@/lib/user-messages";
import * as queryKeys from "@/lib/query-keys";
import { capMapPoints } from "@/lib/search/map-points";

/**
 * Écran large : le point « lg » de Tailwind (64rem), en rem comme lui. Les classes `lg:` (libellé
 * « Tableau », zone de la carte) et ce choix de vue suivent ainsi la même largeur, quelle que soit la
 * taille de police du navigateur.
 */
const DESKTOP_QUERY = "(min-width: 64rem)";

/**
 * Plafond des points dessinés. Le déplacement de la carte reste fluide à ce nombre (mesuré) ; ce qui
 * limite est la relecture IA, un appel pour 100 ventes (`RATE_LIMIT_POLICIES.aiReviewBatch`).
 */
const MAP_POINT_LIMIT = 1_000;

/** Liens d'évitement : invisibles tant qu'ils n'ont pas le focus clavier. */
const SKIP_LINK_CLASSES =
  "sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[80] focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-brand-navy focus:shadow-lg";

const NO_SALES: AuctionSale[] = [];
const NO_PHOTO_MIRRORS: ReadonlyMap<string, SaleMediaMirror> = new Map();

function SearchStatisticsLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Chargement des repères"
      className="border-b border-brand-navy/10 bg-white px-4 py-4 text-sm font-semibold text-ink-soft sm:px-5"
    >
      Chargement des repères…
    </div>
  );
}

const LazyMoreFiltersModal = dynamic(
  () => import("./AdvancedFiltersPanel").then((mod) => mod.MoreFiltersModal),
  { loading: () => <FiltersLoadingFallback /> },
);

// « Mon démarrage » : chargée pour un compte connecté seulement (aucun octet de plus pour un visiteur).
const LazyMonDemarrage = dynamic(
  () => import("@/components/MonDemarrage").then((mod) => mod.MonDemarrage),
  {
    ssr: false,
  },
);

// « Votre suivi » : chargé pour un abonné de l'offre Analyse seulement.
const LazyFollowedSalesPanel = dynamic(
  () => import("./FollowedSalesSummary").then((mod) => mod.FollowedSalesPanel),
  { ssr: false },
);

// Encart des avocats, en fin de liste : chargé après l'hydratation. `ssr: false` est voulu : rendu
// côté serveur, son chunk serait préchargé dans le HTML de la page, et le poids de `/sales` ne
// baisserait qu'en apparence. L'espace réservé a la hauteur minimale de l'encart (`min-h-[240px]`)
// pour que son arrivée ne décale pas la page.
const LazySearchLawyerPlacement = dynamic(
  () => import("./SearchLawyerPlacement").then((mod) => mod.SearchLawyerPlacement),
  { ssr: false, loading: () => <div aria-hidden className="min-h-[240px]" /> },
);

const LazySearchStatisticsPanel = dynamic(
  () => import("./SearchStatisticsPanel").then((mod) => mod.SearchStatisticsPanel),
  { loading: () => <SearchStatisticsLoading /> },
);

/**
 * `serverSeeded` is true when the server already rendered (and dehydrated) the
 * anonymous first page for this exact search. The list then stays visible while
 * the session is being restored instead of being replaced by a skeleton.
 *
 * `serverToday` : jour de Paris du rendu serveur, pour « dont M cette semaine » du titre ; repris
 * à l'hydratation, puis remplacé par le jour du navigateur.
 */
export function SearchPage({
  search,
  serverSeeded = false,
  serverToday,
}: {
  search: SalesSearchParams;
  serverSeeded?: boolean;
  serverToday?: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const pathname = usePublicPathname();
  const queryString = usePageQuery();
  const currentHref = withoutAlertRequest(queryString ? `${pathname}?${queryString}` : pathname);
  // Cartes, liste ou agenda : lu dans l'adresse (`?view=…`), hors des filtres de la recherche.
  const resultsView = useMemo(() => resultsViewOf(new URLSearchParams(queryString)), [queryString]);
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const { writeLater, applyPending } = usePendingWrite();
  // Filtres et comparateur : sur téléphone, « Retour » les referme au lieu de quitter la page.
  const { openedWindow, openWindow, closeWindow, writePageAddress } = usePageWindow<
    "filters" | "comparison"
  >(!isDesktop, applyPending);
  const viewportWrite = useViewportWrite();
  const { schedule: scheduleViewportWrite, cancel: cancelViewportWrite } = viewportWrite;
  // The filters live in the URL: updating them rewrites the query string in place, without a
  // server round trip. Next.js keeps `useSearchParams` in sync with `history.replaceState`.
  // L'affichage (`view`) n'est pas un filtre : il est relu dans l'adresse courante et conservé.
  // `mode` : « push » ajoute une entrée à l'historique du navigateur (ouverture de la carte,
  // changement de page, filtre validé), pour que « Retour » la défasse au lieu de quitter le site ;
  // « replace » remplace l'adresse (saisie en cours : une frappe n'empile rien).
  const writeAddress = useCallback(
    (record: SalesSearchUrlRecord, mode: HistoryMode) => {
      writePageAddress(keepAlertRequest(pathWithSearch(pathname, record)), mode);
    },
    [pathname, writePageAddress],
  );
  const replaceSearch = useCallback(
    (record: SalesSearchUrlRecord, mode: HistoryMode = "replace") => {
      if (!record.searchAsMove) cancelViewportWrite();
      writeAddress(keepCurrentResultsView(record), mode);
    },
    [cancelViewportWrite, writeAddress],
  );
  // Une adresse qui porte une valeur ignorée (`minPrice=-5`, `maxPrice=1e30`, `page=1`, un tri que
  // l'agenda remplace, un `view` répété) est ramenée à ce que la recherche retient réellement, à
  // chaque changement d'adresse (arrivée, retour dans l'historique, lien suivi) : l'adresse partagée
  // dit la même chose que la liste affichée.
  useEffect(() => {
    const canonical = canonicalSalesQuery(new URLSearchParams(queryString));
    if (!canonical) return;
    const next = canonical.toString();
    rewriteAddress(`${pathname}${next ? `?${next}` : ""}${window.location.hash}`);
  }, [pathname, queryString]);
  const { user, loading: authLoading } = useAuth();
  const isPreview = !user;
  const searchRef = useRef(search);
  const [hoveredSaleId, setHoveredSaleId] = useState<string | null>(null);
  const [selectedSaleId, setSelectedSaleId] = useState<string | null>(null);
  const [mapViewport, setMapViewport] = useState<MapViewportChange | null>(null);
  const [wideMap, setWideMap] = useState(false);
  const filtersOpen = openedWindow === "filters";
  // Bouton qui a ouvert la fenêtre des filtres : le focus y revient à sa fermeture (Échap compris).
  const filtersTriggerRef = useRef<HTMLElement | null>(null);
  const changeFiltersOpen = useCallback(
    (open: boolean, trigger?: HTMLElement) => {
      if (!open) return closeWindow();
      if (trigger) filtersTriggerRef.current = trigger;
      openWindow("filters");
    },
    [closeWindow, openWindow],
  );
  const updateSearch = useCallback(
    (patch: Partial<SalesSearchParams>, mode: HistoryMode = "replace") => {
      const next = mergeSalesSearch(searchRef.current, patch);
      replaceSearch(salesSearchToUrlRecord(next), mode);
    },
    [replaceSearch],
  );
  // Un choix de la personne (tri, critère retiré, page) est une étape de l'historique.
  const chooseSearch = useCallback(
    (patch: Partial<SalesSearchParams>) => updateSearch(patch, "push"),
    [updateSearch],
  );
  const mobileMap = useMobileMap(
    !isDesktop && search.map,
    updateSearch,
    viewportWrite.applyPending,
  );
  const [exportingCsv, setExportingCsv] = useState(false);
  const [dpeExplorerOpen, setDpeExplorerOpen] = useState(false);
  const [statisticsOpen, setStatisticsOpen] = useState(false);
  // Fenêtre de création d'alerte ouverte au moins une fois (lecture de l'usage de l'alerte gratuite).
  const [alertDialogOpened, setAlertDialogOpened] = useState(false);
  const [draft, setDraft] = useState<SearchDraft>(() => searchToDraft(search));
  const latestSearchDraftRef = useRef<SearchDraft>(searchToDraft(search));
  const firstSearchDraftSync = useRef(true);
  const firstDraftSync = useRef(true);
  const [center, setCenter] = useState<GeoPoint | null>(null);
  const [geocoding, setGeocoding] = useState(false);
  // Sur bureau, la carte (mapbox-gl + points) ne se télécharge ni ne s'initialise qu'au premier
  // geste fait DANS sa zone (appui, molette, toucher) ou au bouton « Afficher la carte » (voir
  // `useFirstGestureStart`, `MapPreview`, `DesktopMapZone`) : ni le défilement de la liste, ni le
  // survol ne la démarrent, car chaque chargement est facturé. Son cadre est réservé dès que l'écran
  // est large. Sur mobile, elle suit l'ouverture de la fenêtre de carte (`?map=true`). Une adresse
  // qui arrive avec `?map=true` est une demande explicite (lien partagé) : sur bureau, la carte
  // démarre alors sans attendre un geste.
  const [desktopMapStarted, setDesktopMapStarted] = useState(() => Boolean(search.map));
  const mapVisible = isDesktop ? desktopMapStarted : mobileMap.open;
  // La liste est un tableau sur écran large, une liste dense en dessous (et côté serveur).
  const displayedView = effectiveResultsView(resultsView, isDesktop);
  const geographicLabel = search.city || search.department || search.query || "";
  const locationCenter = useLocationCenter(geographicLabel, mapVisible);
  const page = search.page ?? 1;
  const pageSize = search.limit ?? DEFAULT_SEARCH_LIMIT;
  const pageOffset = (page - 1) * pageSize;

  useEffect(() => {
    searchRef.current = search;
  }, [search]);

  const ownDraftNavigations = useRef(new Set<string>());
  const searchDraftSignature = useMemo(() => JSON.stringify(searchToDraft(search)), [search]);

  useEffect(() => {
    latestSearchDraftRef.current = searchToDraft(search);
  }, [search]);

  useEffect(() => {
    if (firstSearchDraftSync.current) {
      firstSearchDraftSync.current = false;
      return;
    }

    if (ownDraftNavigations.current.delete(searchDraftSignature)) return;
    setDraft(latestSearchDraftRef.current);
  }, [searchDraftSignature]);

  useEffect(() => {
    if (firstDraftSync.current) {
      firstDraftSync.current = false;
      return;
    }

    return writeLater(() => {
      const nextSearch = draftToSearch(draft, searchRef.current);
      if (placeChanged(searchRef.current, nextSearch)) Object.assign(nextSearch, LEAVE_MAP_SEARCH);
      const currentRecord = salesSearchToUrlRecord(searchRef.current);
      const nextRecord = salesSearchToUrlRecord(nextSearch);
      if (stableUrlRecord(currentRecord) === stableUrlRecord(nextRecord)) return;
      ownDraftNavigations.current.add(JSON.stringify(searchToDraft(nextSearch)));
      // Un choix (type de vente, case, classe…) est une étape de l'historique, une saisie non.
      replaceSearch(nextRecord, historyModeForDraftChange(searchToDraft(searchRef.current), draft));
    }, 320);
  }, [draft, replaceSearch, writeLater]);

  useEffect(() => {
    if (!search.aroundAddress) {
      setCenter(null);
      setGeocoding(false);
      return;
    }

    let cancelled = false;
    setGeocoding(true);
    geocodeAddress(search.aroundAddress).then((point) => {
      if (cancelled) return;
      setCenter(point);
      setGeocoding(false);
    });

    return () => {
      cancelled = true;
    };
  }, [search.aroundAddress]);

  const searchKey = useMemo(() => salesSearchToUrlRecord(search), [search]);
  const searchKeySignature = useMemo(() => stableUrlRecord(searchKey), [searchKey]);
  const mapSearchKeySignature = useMemo(
    () => stableUrlRecord(salesSearchToUrlRecord({ ...search, page: undefined, limit: undefined })),
    [search],
  );
  const {
    data: entitlementsData,
    isLoading: entitlementsLoading,
    isPending: entitlementsPending,
  } = useAccessPlanQuery(user?.id);
  const hasAnalysisAccess = entitlementsData?.plan.hasAnalysisAccess === true;
  const isDiscovery = Boolean(user) && !hasAnalysisAccess;
  // Le tri par score d'investissement n'existe que dans l'offre Analyse.
  const investmentSortAllowed = !isPreview && !isDiscovery;
  const visibleSort = visibleSearchSort(search.sort, {
    allowInvestmentScore: investmentSortAllowed,
    preview: isPreview,
    hasCenter: Boolean(center),
  });
  // Un tri choisi depuis une page suivante ramène en page 1 : à son arrivée, le focus reste sur la
  // commande utilisée. Seule cette page-là le garde (voir l'effet qui suit `page`).
  const keepFocusOnPageRef = useRef<number | null>(null);
  const chooseSort = (sort: SearchSortKey) => {
    if (page > 1) keepFocusOnPageRef.current = 1;
    chooseSearch({ sort });
  };
  // `isPending`, pas `isLoading` : au rendu où le compte vient d'être reconnu, la requête des droits
  // est activée mais pas encore partie (`isLoading` faux) ; le catalogue partait alors comme pour
  // un compte Découverte, avant de connaître les droits.
  const catalogReady = !authLoading && (isPreview || !entitlementsPending);
  // « Mes points à écarter » (compte Analyse) : filtre de lignes posé dans le navigateur, hors des
  // critères de l'adresse ; un choix ramène à la première page de résultats.
  const backToFirstPage = () => {
    if ((searchRef.current.page ?? 1) > 1) chooseSearch({ page: 1 });
  };
  const excludedSearch = useExcludedPointsSearch(
    !catalogReady ? undefined : user && hasAnalysisAccess ? user.id : null,
    backToFirstPage,
  );
  const rowFilter = excludedSearch.rowFilter;
  // Les lectures filtrées ont leurs propres entrées de cache (même recherche, autres lignes).
  const filteredKey = (signature: string, filter: SearchRowFilter | undefined) =>
    filter ? `${signature}|${filter.key}` : signature;
  const refreshEvery = rowFilter ? WHOLE_SEARCH_REFRESH_MS : 60_000;
  const catalogQueriesReady = catalogReady && !excludedSearch.pending;
  const comparisonScope = catalogReady
    ? `${user?.id ?? "anonymous"}:${isPreview ? "preview" : isDiscovery ? "discovery" : "analysis"}`
    : null;
  const comparison = useSaleComparison(comparisonScope);
  // « Comparer » d'une fiche : `/sales?comparer=<id>` ajoute la vente à la comparaison.
  useCompareFromAddress({
    scope: comparisonScope,
    signedIn: !isPreview,
    discovery: isDiscovery,
    items: comparison.items,
    toggle: comparison.toggle,
  });
  // While the session is restored, a server-seeded page reads the rows the
  // server rendered for the signed-out catalogue (same keys as the dehydrated
  // queries). They are replaced by the signed-in rows as soon as auth settles.
  const serverSeededScope = authLoading && serverSeeded ? ANONYMOUS_PREVIEW_SCOPE : null;
  const catalogScope = comparisonScope ?? serverSeededScope;

  const {
    data: connectedSales,
    error,
    errorUpdateCount: connectedFailures,
    isFetching,
    isLoading,
    isPlaceholderData,
  } = useQuery({
    queryKey: salesSearchQueryKey(filteredKey(searchKeySignature, rowFilter), catalogScope),
    placeholderData: (previous, query) =>
      catalogPlaceholder(previous, query?.queryKey, catalogScope),
    // Les copies de photos arrivent à part (plus bas) : la liste n'attend pas leur appel.
    queryFn: () =>
      fetchSearchResults({
        search,
        preview: isPreview,
        discovery: isDiscovery,
        withMirrors: false,
        rowFilter,
      }),
    enabled: catalogQueriesReady,
    staleTime: refreshEvery,
    // Pas de rafraîchissement en tâche de fond pour le visiteur anonyme : la route d'aperçu garde
    // déjà la réponse 2 à 5 minutes dans le CDN, et une relecture toutes les 60 s désactivait
    // « Page suivante » le temps de la requête.
    refetchInterval: isPreview ? false : refreshEvery,
  });

  const {
    data: connectedTotalCount,
    isLoading: isCountLoading,
    isPlaceholderData: isCountPlaceholder,
  } = useQuery({
    queryKey: salesSearchCountQueryKey(filteredKey(searchKeySignature, rowFilter), catalogScope),
    placeholderData: (previous, query) =>
      catalogPlaceholder(previous, query?.queryKey, catalogScope),
    queryFn: () =>
      fetchSearchCount({ search, preview: isPreview, discovery: isDiscovery, rowFilter }),
    enabled: catalogQueriesReady,
    staleTime: refreshEvery,
    refetchInterval: isPreview ? false : refreshEvery,
  });

  // Ventes que le filtre des points à écarter retire de la recherche (compteur de l'interrupteur) ;
  // `null` : recherche servie sans le filtre (garde-fou de la lecture complète). `hiddenCountFailed` :
  // le calcul a échoué sans qu'aucun compte ne soit encore connu.
  const {
    data: hiddenCount,
    isPending: hiddenCountPending,
    isLoadingError: hiddenCountFailed,
  } = useQuery({
    queryKey: queryKeys.salesSearchHidden(filteredKey(searchKeySignature, rowFilter), catalogScope),
    queryFn: () =>
      fetchSearchHiddenCount({ search, discovery: isDiscovery, rowFilter: rowFilter! }),
    enabled: catalogQueriesReady && rowFilter !== undefined,
    staleTime: refreshEvery,
    refetchInterval: refreshEvery,
  });

  // Liste publique servie dans le HTML pour cette recherche (cache lu sans requête). Un compte
  // reconnu la garde à l'écran, en mode aperçu, pendant la vérification de ses droits et le
  // chargement de sa liste ; elle est remplacée dès que la liste connectée arrive. Rien de réservé
  // n'y figure (c'est l'aperçu de tout visiteur) et aucun droit n'est décidé ici : le serveur
  // choisit ce que la liste connectée contient.
  const publicSales = isPreview
    ? undefined
    : queryClient.getQueryData<AuctionSale[]>(
        salesSearchQueryKey(searchKeySignature, ANONYMOUS_PREVIEW_SCOPE),
      );
  // Un échec de la liste connectée est retenu jusqu'au succès (`errorUpdateCount` survit au nouvel
  // essai, alors que `error` repasse à `null` pendant « Réessayer ») : la liste publique verrouillée
  // ne revient pas pendant le nouvel essai, qui montre un chargement puis la liste ou l'erreur.
  const connectedFailed = Boolean(error) || connectedFailures > 0;
  // Filtre retenu dans l'onglet, en attente du compte ou du profil : la liste publique, non filtrée,
  // ne s'affiche pas (la page attend la liste filtrée).
  const publicListShown =
    !isPreview &&
    connectedSales === undefined &&
    !connectedFailed &&
    !!publicSales &&
    !excludedSearch.pending;
  const listIsPublic = isPreview || publicListShown;
  const publicTotalCount = publicListShown
    ? queryClient.getQueryData<number>(
        salesSearchCountQueryKey(searchKeySignature, ANONYMOUS_PREVIEW_SCOPE),
      )
    : undefined;
  const totalCount = publicListShown ? publicTotalCount : connectedTotalCount;

  // « dont M cette semaine » (titre) : la même recherche bornée aux sept prochains jours, comptée à
  // part (voir `upcomingWeekScope`). Le jour vient du serveur pour l'hydratation, puis du navigateur.
  const [today, setToday] = useState(() => serverToday ?? parisDateKey(new Date()));
  useEffect(() => setToday(parisDateKey(new Date())), []);
  const week = useMemo(() => upcomingWeekScope(search, today), [search, today]);
  const weekSignature = week.kind === "count" ? salesSearchSignature(week.search) : "";
  // La semaine n'est filtrée que si la recherche l'est vraiment : au-delà du garde-fou, la liste et
  // son total sont servis sans le filtre, et « dont M cette semaine » aussi. Compteur en échec : on ne
  // sait pas lequel des deux, la semaine n'est pas comptée (pas de chiffre plutôt qu'un chiffre faux).
  const weekRowFilter = typeof hiddenCount === "number" ? rowFilter : undefined;
  const weekUnknown = rowFilter !== undefined && hiddenCountFailed;
  const { data: connectedWeekCount } = useQuery({
    queryKey: salesSearchCountQueryKey(filteredKey(weekSignature, weekRowFilter), catalogScope),
    placeholderData: (previous, query) =>
      catalogPlaceholder(previous, query?.queryKey, catalogScope),
    queryFn: () =>
      week.kind === "count"
        ? fetchSearchCount({
            search: week.search,
            preview: isPreview,
            discovery: isDiscovery,
            rowFilter: weekRowFilter,
          })
        : 0,
    enabled:
      catalogQueriesReady &&
      week.kind === "count" &&
      !(rowFilter && hiddenCountPending) &&
      !weekUnknown,
    staleTime: refreshEvery,
    refetchInterval: isPreview ? false : refreshEvery,
    retry: false,
  });
  const weekCount =
    week.kind === "none"
      ? 0
      : week.kind === "unavailable" || weekUnknown
        ? null
        : ((publicListShown
            ? queryClient.getQueryData<number>(
                salesSearchCountQueryKey(weekSignature, ANONYMOUS_PREVIEW_SCOPE),
              )
            : connectedWeekCount) ?? null);

  // Copies de photos de la liste connectée : un appel dès que les ventes sont lues (leurs photos en
  // viennent), posé sur la liste à son arrivée. Les copies déjà connues du navigateur s'appliquent
  // tout de suite. Aperçu anonyme : la route apporte déjà les copies.
  const connectedList = connectedSales ?? NO_SALES;
  const connectedIds = useMemo(() => connectedList.map((sale) => sale.id), [connectedList]);
  const { data: photoMirrors } = useQuery({
    queryKey: queryKeys.salesPhotoMirrors(catalogScope, connectedIds),
    queryFn: () => fetchSearchPhotoMirrors(connectedList),
    placeholderData: (previous) => previous,
    enabled: catalogReady && !isPreview && connectedList.length > 0 && isPhotoMirrorEnabled(),
    staleTime: 5 * 60_000,
    retry: false,
  });
  // Copies que la liste publique du serveur porte déjà (`media[].mirror`) : table URL d'origine vers
  // copie, posée tout de suite sur la liste connectée (qui arrive sans copie) et mémorisée par
  // `remember` pour les rafraîchissements. Sans cela, les photos retomberaient sur la source avant
  // de remonter sur la copie (clignotement).
  const publicMirrors = useMemo(
    () => (publicSales ? mirrorsFromSales(publicSales) : NO_PHOTO_MIRRORS),
    [publicSales],
  );
  const knownMirrors = useMemo(
    () =>
      photoMirrors?.size || publicMirrors.size
        ? new Map([...publicMirrors, ...(photoMirrors ?? NO_PHOTO_MIRRORS)])
        : NO_PHOTO_MIRRORS,
    [photoMirrors, publicMirrors],
  );
  const rawSales = useMemo(
    () =>
      publicListShown
        ? publicSales!
        : isPreview
          ? connectedList
          : applyPhotoMirrors(connectedList, knownMirrors, { remember: true }),
    [connectedList, isPreview, knownMirrors, publicListShown, publicSales],
  );

  const {
    data: rawMapSales = NO_SALES,
    isLoading: isMapLoading,
    isPlaceholderData: isMapPlaceholder,
  } = useQuery({
    queryKey: queryKeys.salesSearchMap(
      filteredKey(mapSearchKeySignature, rowFilter),
      comparisonScope,
    ),
    placeholderData: (previous, query) =>
      catalogPlaceholder(previous, query?.queryKey, comparisonScope),
    queryFn: () => fetchSearchMapResults(search, { discovery: isDiscovery, rowFilter }),
    enabled: catalogQueriesReady && !isPreview && mapVisible,
    staleTime: WHOLE_SEARCH_REFRESH_MS,
    refetchInterval: WHOLE_SEARCH_REFRESH_MS,
  });

  // Pépites : la liste publique des identifiants, lue UNE fois (gardée 5 minutes), jamais une fois par carte.
  // Vide tant que le repère n'est pas ouvert (mode « on ») ou en cas de panne : ni pastille, ni filtre.
  const { data: pepiteSaleIds } = useQuery({
    queryKey: queryKeys.pepiteSaleIds(),
    queryFn: () => fetchPepiteSaleIds(),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const pepitesActive = hasPepites(pepiteSaleIds);
  // Parmi les pépites, celles dont le bien est dans le périmètre d'un PPRi (mention courte, sans montant) : la même
  // lecture que la liste ci-dessus (gardée avec elle), sans appel de plus.
  const { data: pepiteExposedSaleIds } = useQuery({
    queryKey: queryKeys.pepiteFloodExposedIds(),
    queryFn: () => fetchPepiteFloodExposedIds(),
    staleTime: 5 * 60_000,
    retry: false,
    enabled: pepitesActive,
  });
  // « Pépites seulement » et « sous la fourchette » sont déjà appliqués par la recherche (listes d'identifiants
  // croisées avec les lignes) : le second passage local ne les rejoue pas, il n'a pas ces listes et viderait l'écran.
  const localFilterSearch = useMemo(
    () =>
      search.pepite || search.belowRange
        ? { ...search, pepite: undefined, belowRange: undefined }
        : search,
    [search],
  );
  // Le second passage local ne filtre que les lignes provisoires d'une recherche précédente. Les lignes de la
  // recherche en cours sont déjà filtrées par elle, et la carte de résultat ou les points de carte n'ont pas
  // toutes les colonnes des critères (surface, code postal, descriptions) : les refiltrer les écarterait à tort.
  const localFilter = (sales: AuctionSale[], placeholder: boolean) =>
    sortClientSearchResults(
      placeholder ? applyClientSearchFilters(sales, localFilterSearch, center) : sales,
      localFilterSearch,
      center,
    );

  const refiltered = usePlaceholderAfterClick(isPlaceholderData);
  const mapRefiltered = usePlaceholderAfterClick(isMapPlaceholder);
  const filteredSales = useMemo(
    () => (listIsPublic ? rawSales : localFilter(rawSales, refiltered)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `localFilter` ne lit que ces valeurs.
    [center, listIsPublic, localFilterSearch, rawSales, refiltered],
  );

  const mappableSales = useMemo(
    () =>
      (!mapVisible
        ? []
        : listIsPublic
          ? rawSales
          : rawMapSales.length
            ? localFilter(rawMapSales, mapRefiltered)
            : localFilter(rawSales, refiltered)
      ).filter(hasCoordinates),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `localFilter` ne lit que ces valeurs.
    [
      center,
      listIsPublic,
      localFilterSearch,
      mapRefiltered,
      mapVisible,
      rawMapSales,
      rawSales,
      refiltered,
    ],
  );
  const displayedSales = filteredSales;
  const mapSales = useMemo(
    () =>
      capMapPoints(mappableSales, MAP_POINT_LIMIT, pepiteSaleIds, selectedSaleId, displayedSales),
    [displayedSales, mappableSales, pepiteSaleIds, selectedSaleId],
  );
  const mappablePointsTotal = mappableSales.length;

  const selectedMapSaleId =
    selectedSaleId && mapSales.some((sale) => sale.id === selectedSaleId) ? selectedSaleId : null;

  const aiReviewSaleIds = useMemo(
    () => [...new Set([...displayedSales, ...mapSales].map((sale) => sale.id).filter(Boolean))],
    [displayedSales, mapSales],
  );
  // Lectures réservées aux comptes connectés : relecture IA, vente choisie sur la carte, alertes.
  const account = useSearchAccountData({
    userId: user?.id ?? null,
    authLoading,
    aiReviewSaleIds,
    aiReviewEnabled: !listIsPublic && !isDiscovery,
    accessScope: comparisonScope,
    discovery: isDiscovery,
    selectedMapSaleId,
    selectedMapSaleEnabled: catalogReady && mapVisible,
    savedAlertsEnabled: alertDialogOpened && entitlementsData?.plan.hasAnalysisAccess === false,
  });
  const aiReviewStatus: AiReviewRequestStatus =
    !user || listIsPublic || isDiscovery || aiReviewSaleIds.length === 0
      ? "disabled"
      : account.aiReviewError
        ? "error"
        : account.aiReviewReady
          ? "ready"
          : "loading";
  // Une relecture lue plus tôt dans la session (droits changés depuis) reste en cache : sans relecture,
  // aucune de ses lignes n'est transmise à la liste ni à la carte.
  const aiReviewBySaleId = aiReviewStatus === "disabled" ? undefined : account.aiReviewBySaleId;
  const figure = { sales: displayedSales, aiReviewBySaleId, aiReviewStatus };
  // Abonné de l'offre Analyse : bandeau « Votre suivi », ligne « Mon dossier » des ventes suivies et
  // colonne « Mon plafond » du tableau (voir `useFollowedSales`, chargé avec le bandeau par
  // `FollowedSalesPanel`). Rien n'est chargé ni lu pour les autres.
  const isAnalysis = Boolean(user) && hasAnalysisAccess;
  const [followedCards, setFollowedCards] = useState<FollowedCardData | null>(null);
  const followedFor = isAnalysis && !authLoading ? (user?.id ?? null) : null;
  // Le suivi d'un compte ne passe jamais à un autre (déconnexion, changement de compte).
  useEffect(() => setFollowedCards(null), [followedFor]);
  const isInitialLoading =
    !publicListShown &&
    ((authLoading && !serverSeeded) || entitlementsLoading || isLoading || excludedSearch.pending);
  // Relecture de fond d'une liste déjà affichée (minuteur du compte connecté) : elle ne désactive
  // rien et ne s'annonce pas. Premier chargement, changement de page ou de filtre, nouvel essai :
  // la liste est occupée.
  const backgroundRefresh =
    isFetching && !isLoading && !isPlaceholderData && connectedSales !== undefined;
  const listBusy = isFetching && !backgroundRefresh;
  // Page ou taille de page refusée par la route (400) : ce n'est pas une panne du catalogue.
  const outOfRange = isOutOfRangeSearchError(error);
  // Au-delà de la page 1, la pagination l'explique et propose la page 1 ; page 1 (taille de page
  // refusée), le message de l'erreur s'affiche dans la liste.
  const pageOutOfRange = outOfRange && page > 1;
  // « Retour aux ventes » d'une fiche : la liste défile jusqu'à la carte consultée.
  useRestoreSaleCard(!isInitialLoading && rawSales.length > 0);
  const startDesktopMap = useCallback(() => setDesktopMapStarted(true), []);
  useFirstGestureStart({
    enabled: isDesktop && !desktopMapStarted,
    onStart: startDesktopMap,
    zoneId: DESKTOP_MAP_ZONE_ID,
  });
  const activeFiltersCount = countActiveSearchFilters(search);
  const activeFilters = useMemo(() => activeFilterChips(search), [search]);
  // Liste publique sans compteur public : on n'invente pas un total avec la longueur de la page
  // (24 au lieu de 2 276) ; l'en-tête annonce « Recherche en cours… » (voir `publicTotalMissing`).
  const publicTotalMissing = publicListShown && publicTotalCount === undefined;
  const displayCount = totalCount ?? (publicListShown ? 0 : filteredSales.length);
  const filteredCount = displayedSales.length;
  const totalPages = searchTotalPages(totalCount, pageSize);
  // Le total décide, pas la longueur de la page : une vente retirée entre deux lectures la raccourcit.
  // Sans aucune ligne (chargement, erreur, page vide), rien n'est proposé. Tant que le total affiché est
  // celui de la recherche précédente, il ne dit rien de celle-ci : il faut une page pleine.
  const hasMore =
    rawSales.length > 0 &&
    page < totalPages &&
    (!isCountPlaceholder || rawSales.length >= pageSize);
  const hasPrevious = page > 1;
  // La pagination s'affiche dès qu'il y a une page à parcourir ou des résultats (voir SearchPagination).
  const paginationVisible = hasMore || hasPrevious || filteredCount > 0;
  // Total connu et nul, première page, pas d'erreur : le premier écran ne montre que l'état vide et ses
  // actions (critères à retirer, élargir la zone), sans réglages de tri ni liens d'aide à lire avant.
  const noResults =
    !isInitialLoading &&
    !listBusy &&
    !isCountLoading &&
    !publicTotalMissing &&
    !error &&
    page === 1 &&
    displayCount === 0 &&
    filteredCount === 0;
  // Total annoncé par le bouton de la fenêtre des filtres (« Afficher 1 646 ventes ») : seulement
  // quand les critères saisis sont déjà ceux de la liste et que celle-ci est à jour. Sinon le
  // bouton garde son libellé neutre plutôt que d'annoncer le total d'une autre recherche.
  const draftMatchesSearch = useMemo(
    () =>
      stableUrlRecord(
        salesSearchToUrlRecord({
          ...draftToSearch(draft, search),
          page: undefined,
          limit: undefined,
        }),
      ) === mapSearchKeySignature,
    [draft, mapSearchKeySignature, search],
  );
  const filtersResultCount =
    draftMatchesSearch && !listBusy && !isInitialLoading && !isCountLoading && totalCount != null
      ? totalCount
      : null;
  // Un tableau a besoin de largeur : sans « Agrandir la carte », les résultats prennent plus de place.
  // Liste et carte côte à côte dans la largeur de la page (maquette : 1,6 pour 1).
  const splitClass = wideMap
    ? "lg:grid-cols-[minmax(420px,1fr)_minmax(0,1.6fr)]"
    : displayedView === "table"
      ? "lg:grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)]"
      : "lg:grid-cols-[minmax(0,1.571fr)_minmax(0,1fr)]";
  // Le total du titre : seulement un total connu, jamais la longueur de la page en attendant.
  const listCountLoading =
    isInitialLoading || publicTotalMissing || (isCountLoading && !publicListShown);
  const listHasError = Boolean(error) && !pageOutOfRange && rawSales.length === 0;
  const titleTotal = listCountLoading || listHasError ? null : (totalCount ?? null);
  // La vue rendue ; en agenda, les ventes de la page regroupées par jour, calculées une fois pour
  // l'affichage et la fiche.
  const resultsLayout = useMemo(
    () =>
      displayedView === AGENDA_VIEW
        ? salesAgenda(
            displayedSales,
            { aiReviewBySaleId, aiReviewStatus },
            { today, page, pageSize, pageLength: rawSales.length, totalCount },
          )
        : displayedView,
    [
      aiReviewBySaleId,
      aiReviewStatus,
      displayedSales,
      displayedView,
      page,
      pageSize,
      rawSales,
      today,
      totalCount,
    ],
  );
  // « 3 sur 24 dans votre recherche » sur la fiche : la page affichée, dans son ordre à l'écran, avec
  // le total du titre. Jamais pendant un chargement (les lignes à l'écran seraient celles d'avant).
  useEffect(() => {
    if (isInitialLoading || listBusy) return;
    rememberSearchTrail({
      returnTo: currentHref,
      saleIds: (typeof resultsLayout === "string"
        ? displayedSales
        : agendaSales(resultsLayout)
      ).map((sale) => sale.id),
      offset: pageOffset,
      total: titleTotal,
    });
  }, [
    currentHref,
    displayedSales,
    isInitialLoading,
    listBusy,
    pageOffset,
    resultsLayout,
    titleTotal,
  ]);
  const statisticsLocked =
    isPreview || entitlementsData?.plan.features.salesStatistics !== "included";
  const dpeLocked = isPreview || entitlementsData?.plan.features.dpeExplorer !== "included";
  const csvExportLocked =
    isPreview || entitlementsData?.plan.features.salesCsvExport !== "included";
  const { emailRecapEnabled, savedAlerts } = account;
  const freeAlertUsage = savedAlerts
    ? { used: savedAlerts.filter((alert) => alert.is_active).length, limit: FREE_ALERT_LIMIT }
    : null;
  const openAlertDialog = useCallback(() => setAlertDialogOpened(true), []);
  // « Repères sur cette recherche » : repères du serveur et explorateur DPE pour les comptes qui y ont droit.
  const statisticsData = useSearchStatisticsData({
    search,
    searchKeySignature,
    // Filtre actif : la page affichée est filtrée, alors que les repères portent sur toute la
    // recherche (voir la mention près d'eux) ; pas de repli calculé sur elle.
    sales: rowFilter ? null : displayedSales,
    statisticsOpen,
    statisticsLocked,
    dpeExplorerOpen,
    dpeLocked,
    signedIn: Boolean(user) && !authLoading,
    initialLoading: isInitialLoading,
  });

  const resetFilters = useCallback(() => {
    setDraft(emptySearchDraft());
    replaceSearch(salesSearchToUrlRecord({ sort: search.sort }), "push");
  }, [replaceSearch, search.sort]);

  const keepOnlyPepite = useCallback(() => {
    setDraft({ ...emptySearchDraft(), pepite: true });
    replaceSearch(salesSearchToUrlRecord({ pepite: true, sort: search.sort }), "push");
  }, [replaceSearch, search.sort]);

  // Mesure : « Pépites seulement » passe de faux à vrai (clic sur le filtre, sur le bouton de la liste vide ou
  // lien partagé suivi ensuite). Une page ouverte déjà filtrée n'est pas comptée.
  const pepiteOnly = search.pepite === true;
  const previousPepiteOnlyRef = useRef(pepiteOnly);
  useEffect(() => {
    if (pepiteOnly && !previousPepiteOnlyRef.current) trackProductEvent("pepite_filter_used");
    previousPepiteOnlyRef.current = pepiteOnly;
  }, [pepiteOnly]);

  const previousPageRef = useRef(page);
  useEffect(() => {
    // Toute autre page que celle visée par le tri annule le focus gardé.
    if (keepFocusOnPageRef.current !== page) keepFocusOnPageRef.current = null;
    if (previousPageRef.current === page || listBusy || isInitialLoading) return;
    previousPageRef.current = page;
    const results = document.getElementById(SALES_RESULTS_ID);
    results?.scrollIntoView({ block: "start", behavior: "instant" });
    if (keepFocusOnPageRef.current === null) results?.focus({ preventScroll: true });
  }, [page, listBusy, isInitialLoading]);

  // Address of another page of the same search (`/sales?…&page=N`, page 1 without `page`): the
  // pagination renders real links with it. The canonical stays `/sales` (see sales/page.tsx).
  const pageHref = (targetPage: number): string | undefined =>
    targetPage < 1
      ? undefined
      : pathWithSearch(
          pathname,
          withResultsView(
            salesSearchToUrlRecord(mergeSalesSearch(search, { page: targetPage })),
            resultsView,
          ),
        );

  // L'agenda choisi depuis un autre tri pose le sien : une étape de l'historique, comme un tri.
  const changeResultsView = useCallback(
    (view: ResultsView) => {
      const { record, sorted } = resultsViewAddress(searchRef.current, view);
      if (sorted && (searchRef.current.page ?? 1) > 1) keepFocusOnPageRef.current = 1;
      writeAddress(record, sorted ? "push" : "replace");
    },
    [writeAddress],
  );

  const loadNextPage = useCallback(() => {
    if (!hasMore || listBusy) return;
    chooseSearch({ page: page + 1 });
  }, [chooseSearch, hasMore, listBusy, page]);

  const loadPreviousPage = useCallback(() => {
    if (!hasPrevious || listBusy) return;
    chooseSearch({ page: page - 1 });
  }, [chooseSearch, hasPrevious, listBusy, page]);

  const goToPage = useCallback(
    (targetPage: number) => {
      if (listBusy) return;
      chooseSearch({ page: targetPage });
    },
    [chooseSearch, listBusy],
  );

  const handleMapSelect = useCallback((saleId: string) => {
    setSelectedSaleId(saleId);
    window.setTimeout(() => scrollToSaleCard(saleId), 40);
  }, []);

  const handleViewportChange = useCallback(
    (viewport: MapViewportChange) => {
      setMapViewport((current) =>
        current && areMapViewportsClose(current, viewport) ? current : viewport,
      );

      // Cadrage de départ de la carte (zone de l'adresse restaurée, ou France) : pas un déplacement de
      // la personne, l'adresse de la recherche n'est pas réécrite.
      if (viewport.initial) return;
      // Une carte refermée reste montée et change encore de taille avec l'écran.
      if (!mapVisible || isPreview || !searchRef.current.searchAsMove) return;
      scheduleViewportWrite(() => updateSearch({ viewport: viewport.bounds }));
    },
    [isPreview, mapVisible, scheduleViewportWrite, updateSearch],
  );

  const handleSearchAsMoveChange = useCallback(
    (enabled: boolean) => {
      updateSearch(
        enabled ? { searchAsMove: true, viewport: mapViewport?.bounds } : LEAVE_MAP_SEARCH,
      );
    },
    [mapViewport, updateSearch],
  );

  const mapPanelProps = {
    sales: mapSales,
    geographicLabel,
    onSearchViewport: () => {
      if (!isPreview && mapViewport) updateSearch({ viewport: mapViewport.bounds });
    },
    locationCenter,
    initialViewport: search.viewport ?? null,
    totalCount,
    mappablePointsTotal,
    hoveredSaleId,
    selectedSaleId,
    selectedSaleDetail:
      account.selectedMapSaleDetail?.id === selectedMapSaleId
        ? account.selectedMapSaleDetail
        : null,
    selectedSaleDetailLoading: Boolean(selectedMapSaleId && account.selectedMapSaleDetailLoading),
    isLoading: isInitialLoading || isMapLoading,
    // Sans point de carte lu, la carte montre les lignes de la liste (`mappableSales`).
    showsPreviousSearch: isMapPlaceholder || (rawMapSales.length === 0 && isPlaceholderData),
    // Rien n'est dit sans preuve : ni sur le total d'une recherche précédente, ni sans vente lue (échec).
    emptyReason: isCountPlaceholder
      ? null
      : noResults
        ? ("noResults" as const)
        : displayedSales.length > 0 || rawMapSales.length > 0
          ? ("unlocated" as const)
          : null,
    searchAsMove: !isPreview && Boolean(search.searchAsMove),
    preview: listIsPublic,
    showDpeLegend: !dpeLocked,
    aiReviewBySaleId,
    aiReviewStatus,
    pepiteSaleIds,
    pepiteExposedSaleIds,
    onHover: setHoveredSaleId,
    onSelect: handleMapSelect,
    onDeselect: () => setSelectedSaleId(null),
    onViewportChange: handleViewportChange,
    onSearchAsMoveChange: handleSearchAsMoveChange,
    // Sur mobile la carte recouvre la liste : « Voir la liste » la referme.
    onShowList: () => {
      if (!isDesktop) mobileMap.closeMap();
    },
  };

  const alertable = countAlertableSearchFilters(search) > 0;
  const unfollowedNote =
    search.aroundAddress && !center && !geocoding
      ? ALERT_ADDRESS_UNLOCATED_TEXT
      : unfollowedAlertNote(search);
  const {
    createAlertFromSearch,
    explainReservedFeature,
    saving: savingAlert,
    ready: alertCreationReady,
  } = useCreateAlert({
    // Sans critère d'alerte, rien à retrouver : l'adresse nue mène un nouveau compte à `/bienvenue`.
    returnTo: alertable ? withAlertRequest(currentHref) : currentHref,
    // Pendant la recherche d'une nouvelle adresse, `center` est encore le point de la précédente.
    center: geocoding ? null : center,
  });
  const alertRequest = useAlertRequest({
    search,
    queryString,
    ready: alertCreationReady,
    alertable,
  });

  async function saveSearch(options?: SaveSearchOptions): Promise<boolean> {
    const result = await alertRequest.track(() => createAlertFromSearch(search, options));
    if (result.status !== "created") return false;
    // Le décompte de l'alerte gratuite (« 1/1 utilisée ») doit refléter celle qui vient d'être créée.
    if (user) void queryClient.invalidateQueries({ queryKey: queryKeys.savedAlerts(user.id) });
    return true;
  }

  // Bouton d'alerte de la recherche (en-tête du catalogue, état vide) : mêmes droits partout.
  const alertButtonProps = {
    saving: savingAlert,
    signedIn: Boolean(user),
    dailyAllowed: hasAnalysisAccess,
    emailRecapEnabled,
    freeAlertUsage: hasAnalysisAccess ? null : freeAlertUsage,
    unfollowedNote,
    onOpen: openAlertDialog,
    onClick: saveSearch,
  };

  // Visiteur : les pastilles réservées aux comptes mènent à l'inscription, qui le ramène sur cette
  // recherche (critères saisis compris) avec le filtre qu'il vient de choisir.
  const signupLinkWith = (patch: Partial<SalesSearchParams>) =>
    loginPathWithRedirect(
      pathWithSearch(
        pathname,
        withResultsView(
          salesSearchToUrlRecord(mergeSalesSearch(draftToSearch(draft, search), patch)),
          resultsView,
        ),
      ),
      { mode: "investor" },
    );
  const signupLinks = isPreview
    ? {
        belowRange: signupLinkWith({ belowRange: true }),
        noPointsToVerify: signupLinkWith({ noPointsToVerify: true }),
      }
    : undefined;

  async function exportCsv() {
    if (authLoading) {
      toast.message("Vérification de votre compte en cours. Réessayez dans un instant.");
      return;
    }
    if (!user) {
      router.push(loginPathWithRedirect(currentHref, { reason: "export" }));
      return;
    }
    if (entitlementsLoading || !entitlementsData) {
      toast.message("Vérification de votre compte en cours. Réessayez dans un instant.");
      return;
    }
    if (csvExportLocked) {
      await explainReservedFeature("L'export CSV est réservé à l'offre Analyse.");
      return;
    }

    setExportingCsv(true);
    try {
      const { blob, filename } = await exportSalesCsv({ search });
      downloadBlob(blob, filename);
      toast.success("Export CSV prêt");
    } catch (exportError) {
      toast.error(userMessage(exportError, "Export impossible"));
    } finally {
      setExportingCsv(false);
    }
  }

  // Liens d'évitement et en-tête du site (bannière) avant l'élément `main`, qui commence au titre.
  return (
    <>
      <a href={`#${SALES_RESULTS_ID}`} className={SKIP_LINK_CLASSES}>
        Aller aux résultats
      </a>
      {paginationVisible ? (
        <a href={`#${SALES_PAGINATION_ID}`} className={SKIP_LINK_CLASSES}>
          Aller à la pagination
        </a>
      ) : null}
      {isDesktop ? (
        <a href={`#${DESKTOP_MAP_ZONE_ID}`} className={SKIP_LINK_CLASSES}>
          Aller à la carte
        </a>
      ) : null}
      {/* La pilule des autres pages, qui défile : c'est la barre de recherche qui reste à l'écran. */}
      <SiteHeader className="absolute" />
      {/* Région présente dès le départ (vide) : l'annonce suivante sera bien lue. */}
      <p role="status" className="sr-only">
        {listBusy && !isInitialLoading ? "Mise à jour des résultats" : null}
      </p>

      <main
        id="contenu"
        data-flush-footer
        className="min-h-screen bg-background text-brand-navy [--sales-header-height:8.5rem]"
      >
        <SearchHeader
          draft={draft}
          setDraft={setDraft}
          activeFiltersCount={activeFiltersCount}
          filtersOpen={filtersOpen}
          signedIn={Boolean(user)}
          pepitesActive={pepitesActive}
          signupLinks={signupLinks}
          isDesktop={isDesktop}
          onFiltersOpenChange={changeFiltersOpen}
          onReset={resetFilters}
          intro={
            <SalesCatalogueHead
              search={search}
              total={titleTotal}
              week={weekCount}
              followed={
                followedFor ? (
                  <LazyFollowedSalesPanel
                    key={followedFor}
                    userId={followedFor}
                    today={today}
                    aiReviewBySaleId={aiReviewBySaleId}
                    aiReviewStatus={aiReviewStatus}
                    onCardData={setFollowedCards}
                  />
                ) : null
              }
              // Actions de la recherche. Droits inchangés : export réservé à l'offre Analyse, alerte gratuite.
              actions={
                <>
                  {/* Sans résultat, l'action principale est dans l'état vide (« Effacer les filtres »). */}
                  <SaveSearchButton secondary={noResults} {...alertButtonProps} />
                  <CsvExportButton
                    exporting={exportingCsv}
                    locked={csvExportLocked}
                    onClick={exportCsv}
                  />
                  {excludedSearch.exportNote ? (
                    <p className="text-xs leading-normal text-ink-soft max-lg:hidden lg:max-w-64">
                      {excludedSearch.exportNote}
                    </p>
                  ) : null}
                </>
              }
            />
          }
        />

        <AuthConnectionBanner className="my-3" />
        <RequestedAlertPrompt
          open={alertRequest.open}
          saving={savingAlert}
          unfollowedNote={unfollowedNote}
          onCreate={async () => (alertRequest.stillOpen() ? saveSearch() : true)}
          onDismiss={alertRequest.close}
        />
        {user ? <LazyMonDemarrage className="border-t-0 px-(--page-gutter)" /> : null}

        {isDesktop || noResults ? null : (
          <MobileMapBand figure={figure} onPreload={preloadMapModules} onOpen={mobileMap.openMap} />
        )}

        <div
          className={`grid min-h-[calc(100svh_-_var(--sales-header-height))] grid-cols-1 ${splitClass}`}
        >
          <section
            id={SALES_RESULTS_ID}
            tabIndex={-1}
            // La barre de filtres ne colle à l'écran qu'à partir de lg : en dessous, rien à dégager.
            className="min-w-0 scroll-mt-3 [--lot-end:var(--page-gutter)] [--lot-start:var(--page-gutter)] lg:order-1 lg:scroll-mt-(--sales-header-height) lg:[--lot-end:1.625rem] lg:max-[90rem]:[--lot-visual:148px]"
            aria-label="Résultats de recherche"
            aria-busy={listBusy}
          >
            {/* Barre de liste : « Page X sur Y » (le total est dans le titre), le tri, puis l'affichage. Les
              liens d'aide sont au pied de la liste (`ResultsHelp`). Sans résultat, tri et affichage
              disparaissent : l'état vide et ses actions montent au premier écran. */}
            {/* Mobile : page et tri sur une ligne (le tri se tronque plutôt que de passer dessous),
              l'affichage sur la suivante, à droite ; à 320 px les trois ne tiennent pas ensemble. */}
            <div
              className={`grid min-h-14 grid-cols-[auto_minmax(0,1fr)] items-center justify-items-end gap-x-3 py-1 text-[0.9375rem] sm:flex sm:flex-wrap sm:gap-x-6 ${LIST_INSET_CLASSES}`}
            >
              <ResultsSummary
                displayCount={displayCount}
                isLoading={listCountLoading}
                hasError={listHasError}
                geocoding={geocoding}
                page={page}
                totalPages={totalPages}
                refreshing={listBusy && !isInitialLoading}
              />
              {noResults ? null : (
                <div className="contents xl:flex xl:min-w-0 xl:flex-wrap xl:items-center xl:justify-end xl:gap-x-6">
                  {/* Un affichage qui impose son tri (l'agenda) : pas de tri à choisir. */}
                  {sortImposedByView(resultsView) !== undefined ? null : (
                    <span className="flex min-w-0 max-w-full items-center gap-2">
                      <span aria-hidden="true" className="hidden text-ink-soft sm:inline">
                        Trier
                      </span>
                      <SortDropdown
                        preview={isPreview}
                        hasCenter={Boolean(center)}
                        investmentScore={investmentSortAllowed}
                        sort={visibleSort}
                        onChange={chooseSort}
                      />
                    </span>
                  )}
                  <div className="col-span-2 justify-self-start sm:contents">
                    <ResultsViewToggle view={resultsView} onChange={changeResultsView} />
                  </div>
                  <LayoutToggle wideMap={wideMap} onToggle={() => setWideMap((value) => !value)} />
                </div>
              )}
            </div>
            {/* Reste affiché sans résultat : la personne peut toujours désactiver le filtre. */}
            {excludedSearch.controls(hiddenCountFailed ? "unavailable" : hiddenCount)}
            <SaleComparisonBar
              key={comparisonScope ?? "loading"}
              items={comparison.items}
              returnTo={currentHref}
              userId={user?.id ?? null}
              onRemove={comparison.remove}
              onClear={comparison.clear}
              onRestore={comparison.replace}
              open={openedWindow === "comparison"}
              onOpenChange={(open) => (open ? openWindow("comparison") : closeWindow())}
              hideWhenEmpty
            />

            <SearchResultsList
              sales={displayedSales}
              returnTo={currentHref}
              locked={listIsPublic}
              analysisLocked={isDiscovery && !publicListShown}
              isLoading={isInitialLoading}
              error={pageOutOfRange ? null : error}
              // Le total et les autres lectures échouent souvent avec la liste : tout ce qui a échoué repart.
              onRetry={() =>
                void queryClient.refetchQueries({
                  type: "active",
                  predicate: (query) => query.state.status === "error",
                })
              }
              selectedSaleId={selectedSaleId}
              hoveredSaleId={hoveredSaleId}
              onHover={setHoveredSaleId}
              onSelect={setSelectedSaleId}
              comparedSaleIds={comparison.items.map((item) => item.id)}
              comparisonDisabled={!catalogReady}
              onToggleComparison={comparison.toggle}
              aiReviewBySaleId={aiReviewBySaleId}
              aiReviewStatus={aiReviewStatus}
              excludedNoteFor={listIsPublic ? undefined : excludedSearch.noteFor}
              dossierBySaleId={
                followedFor && !listIsPublic ? followedCards?.dossierBySaleId : undefined
              }
              sort={visibleSort}
              onSortChange={chooseSort}
              lastChangeBySaleId={
                followedFor && !listIsPublic ? followedCards?.lastChangeBySaleId : undefined
              }
              activeFilters={activeFilters}
              onRemoveFilter={(filter) => chooseSearch(filter.clear)}
              onResetFilters={resetFilters}
              onShowFrance={
                hasGeographicFilter(search) ? () => chooseSearch(WHOLE_FRANCE_PATCH) : undefined
              }
              hideEmptyState={page > 1}
              view={resultsLayout}
              pepiteSaleIds={pepiteSaleIds}
              pepiteExposedSaleIds={pepiteExposedSaleIds}
              pepiteEmpty={{
                count: pepiteSaleIds?.size ?? 0,
                // Garde la seule pépite (et le tri) : les autres critères sont retirés.
                onKeepOnlyPepite: keepOnlyPepite,
                onAlert: () => void saveSearch(),
                alertSaving: savingAlert,
              }}
              // Sans résultat : l'alerte de la recherche est proposée dans l'état vide lui-même.
              emptyAlertAction={<SaveSearchButton secondary {...alertButtonProps} />}
              // Encart des avocats : en fin de liste, sur la première page seulement.
              sponsoredPlacement={
                page === 1 ? (
                  <LazySearchLawyerPlacement
                    geographicLabel={geographicLabel}
                    city={search.city}
                    department={search.department}
                    pepites={pepitesActive}
                  />
                ) : undefined
              }
            />

            {!alertRequest.open &&
            !isInitialLoading &&
            !error &&
            page === 1 &&
            activeFiltersCount > 0 &&
            // Aucun résultat : l'état vide porte déjà l'alerte.
            displayCount > 0 &&
            displayCount < FEW_RESULTS_ALERT_THRESHOLD ? (
              <SectorAlertPrompt resultCount={displayCount} alertButton={alertButtonProps} />
            ) : null}

            <SearchPagination
              hasMore={hasMore}
              hasPrevious={hasPrevious}
              isFetching={listBusy}
              loadedCount={filteredCount}
              totalCount={totalCount}
              page={page}
              pageSize={pageSize}
              onNext={loadNextPage}
              onPrevious={loadPreviousPage}
              nextHref={pageHref(page + 1)}
              previousHref={pageHref(page - 1)}
              pageHref={pageHref}
              onGoToPage={goToPage}
              onFirstPage={() => chooseSearch({ page: 1 })}
              firstHref={pageHref(1)}
              outOfRange={outOfRange}
            />

            {noResults || isInitialLoading ? null : (
              <ResultsHelp investmentScore={investmentSortAllowed} pepites={pepitesActive} />
            )}

            {excludedSearch.exportNote ? (
              // Sur ordinateur, la même mention est à côté de l'export, en haut de page.
              <p
                className={`pt-3 text-xs leading-normal text-ink-soft lg:hidden ${LIST_INSET_CLASSES}`}
              >
                {excludedSearch.exportNote}
              </p>
            ) : null}
            {statisticsLocked ? null : (
              <details
                className={LIST_INSET_CLASSES}
                onToggle={(event) => setStatisticsOpen(event.currentTarget.open)}
              >
                <summary className="ruled-link">Repères sur cette recherche</summary>
                {statisticsOpen ? (
                  <LazySearchStatisticsPanel
                    statistics={statisticsData.statistics}
                    dpeLocked={dpeLocked}
                    loading={entitlementsLoading || statisticsData.loading}
                    dpeExplorer={statisticsData.dpeExplorer}
                    dpeExplorerLoading={statisticsData.dpeExplorerLoading}
                    dpeExplorerError={statisticsData.dpeExplorerError}
                    dpeExplorerRequested={dpeExplorerOpen}
                    onLoadDpeExplorer={() => {
                      setDpeExplorerOpen(true);
                      if (dpeExplorerOpen) void statisticsData.refetchDpeExplorer();
                    }}
                  />
                ) : null}
              </details>
            )}
            <Footer />
          </section>

          {/* Always rendered (hidden below lg): the two-column layout is decided by CSS
            alone, so nothing shifts when the media query resolves after hydration. */}
          <aside className="relative hidden halftone lg:order-2 lg:block">
            {isDesktop ? (
              <DesktopMapZone
                started={desktopMapStarted}
                onStart={startDesktopMap}
                figure={{ ...figure, activeSaleId: hoveredSaleId }}
              >
                <LazyMapPanel {...mapPanelProps} />
              </DesktopMapZone>
            ) : null}
          </aside>
        </div>

        {filtersOpen ? (
          <LazyMoreFiltersModal
            open={filtersOpen}
            analysisLocked={isPreview || isDiscovery}
            preview={isPreview}
            pepitesActive={pepitesActive}
            draft={draft}
            setDraft={setDraft}
            activeFiltersCount={activeFiltersCount}
            resultCount={filtersResultCount}
            onClose={closeWindow}
            onReset={resetFilters}
            returnFocusRef={filtersTriggerRef}
          />
        ) : null}

        <MobileMapToggle
          comparedCount={comparison.items.length}
          onOpenComparison={() => openWindow("comparison")}
          // Le module de la carte (et Mapbox GL) se télécharge dès l'appui, pendant que le doigt se
          // relève : la carte est prête, ou presque, au moment du clic.
          onPreloadMap={preloadMapModules}
          onOpenMap={mobileMap.openMap}
        />

        <MobileMapDialog
          open={mobileMap.open}
          desktop={isDesktop}
          onClose={mobileMap.closeMap}
          shownCount={mapSales.length}
          totalCount={mappablePointsTotal}
        >
          <LazyMapPanel {...mapPanelProps} />
        </MobileMapDialog>
      </main>
    </>
  );
}
