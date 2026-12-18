"use client";

import "mapbox-gl/dist/mapbox-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";
import type mapboxgl from "mapbox-gl";
import type { LngLatBoundsLike, MapLayerMouseEvent, MapMouseEvent } from "mapbox-gl";
import Check from "lucide-react/dist/esm/icons/check.js";
import LoaderCircle from "lucide-react/dist/esm/icons/loader-circle.js";
import MapIcon from "lucide-react/dist/esm/icons/map.js";
import MapPin from "lucide-react/dist/esm/icons/map-pin.js";
import Minus from "lucide-react/dist/esm/icons/minus.js";
import Navigation from "lucide-react/dist/esm/icons/navigation.js";
import Plus from "lucide-react/dist/esm/icons/plus.js";
import type { GeographicBoundary } from "@/lib/geographic-boundary";
import {
  disableMapboxTelemetry,
  getMapboxAccessToken,
  getMapboxStyleUrl,
  mapboxLocaleFr,
} from "@/lib/mapbox";
import {
  type MapboxSaleFeatureCollection,
  buildMapboxSaleFeatureCollection,
  saleIdsByPosition,
} from "@/lib/mapbox-sales";
import {
  CLUSTER_LAYER_ID,
  SALE_HIT_LAYER_ID,
  addBoundaryLayers,
  addSalesLayers,
  openCluster,
  setBoundaryData,
  setSalesData,
  saleIdsAt,
  updateActiveLayer,
} from "./map-sales-layers";
import {
  type MappedSale,
  type PopupAccess,
  type ReviewedMapSale,
  type SaleGroups,
  type SaleStackPopup,
  openSaleStackPopup,
  salePopupHtml,
} from "./map-sale-popup";
import { hasCoordinates } from "@/lib/search/search-filters";
import { framingPoints, isInMetropolitanFrance } from "@/lib/search/map-framing";
import type { ViewportBounds } from "@/lib/search/search-url-state";
import type { AuctionSale } from "@/lib/types";
import {
  AI_REVIEW_ENERGY_FIELD_KEYS,
  NOTHING_BLOCKED,
  getAiReviewFieldResult,
  saleBlockedFields,
  type AiReviewFieldKey,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import { MapFallback } from "./MapFallback";
import { MapLegend } from "./MapLegend";

// Chargé à la demande par l'effet de création de la carte (import dynamique).
let mapboxRuntime: typeof mapboxgl | null = null;

const DEFAULT_MAP_CENTER: [number, number] = [1.7191, 46.7111];
const DEFAULT_MAP_ZOOM = 5.7;
const DEFAULT_MOBILE_MAP_ZOOM = 4.8;
const MIN_MAP_ZOOM = 4;
const MAX_MAP_ZOOM = 18;
const MAX_FIT_ZOOM = 13;
const FRANCE_BOUNDS: LngLatBoundsLike = [
  [-5.6, 41.0],
  [9.7, 51.5],
];
const FIT_PADDING = { top: 82, right: 70, bottom: 86, left: 70 };
const MOBILE_FIT_PADDING = { top: 88, right: 30, bottom: 120, left: 30 };

export type MapPanelProps = {
  locationCenter?: { lat: number; lng: number; zoom?: number } | null;
  /**
   * Zone de la recherche (`viewport` de l'adresse) : au premier chargement la carte s'y cadre, sans
   * animation, au lieu de la France. Lue une seule fois, au démarrage de la carte.
   */
  initialViewport?: ViewportBounds | null;
  geographicLabel?: string;
  totalCount?: number;
  /** Points localisables de la recherche avant le plafond d'affichage (voir `sales`). */
  mappablePointsTotal?: number;
  preview?: boolean;
  showDpeLegend?: boolean;
  sales: AuctionSale[];
  hoveredSaleId: string | null;
  selectedSaleId: string | null;
  selectedSaleDetail?: AuctionSale | null;
  selectedSaleDetailLoading?: boolean;
  isLoading: boolean;
  searchAsMove: boolean;
  aiReviewBySaleId?: Readonly<Record<string, readonly AiReviewProjectionReadModel[]>>;
  aiReviewStatus?: AiReviewRequestStatus;
  /** Pépites publiables (liste publique) : anneau et glyphe sur la carte, ligne « Pépite » dans la fenêtre. */
  pepiteSaleIds?: ReadonlySet<string>;
  /** Parmi les pépites, celles dont le bien est dans le périmètre d'un PPRi (mention courte, sans montant). */
  pepiteExposedSaleIds?: ReadonlySet<string>;
  onHover: (saleId: string | null) => void;
  onSelect: (saleId: string) => void;
  /** Liste des ventes d'un même point ouverte : plus aucune vente n'est sélectionnée. */
  onDeselect: () => void;
  onViewportChange: (viewport: MapViewportChange) => void;
  onSearchAsMoveChange: (enabled: boolean) => void;
  onSearchViewport?: () => void;
  /** Appelé par « Voir la liste » quand la carte ne peut pas s'afficher. */
  onShowList?: () => void;
};

export type MapViewportChange = {
  bounds: ViewportBounds;
  zoom: number;
  /**
   * Vrai tant que la carte n'a pas fini son cadrage de départ (et pour ce cadrage lui-même) : ce
   * n'est pas un déplacement de la personne, l'adresse de la recherche ne doit pas être réécrite.
   */
  initial?: boolean;
};

type MapboxMap = mapboxgl.Map;
type GestureEventData = { originalEvent: Event };
/**
 * Vente de la carte vidée de ce que la relecture IA retient, avec les champs retenus (`blocked`) : la
 * bulle les lit pour dire la même chose que la liste (« Type de bien à confirmer »). Mêmes règles que
 * la copie de la fiche (`saleForAiReviewDisplay`), à changer ensemble ; elle n'est pas réutilisée ici
 * parce qu'elle alourdit le JavaScript client (mesuré le 18/12/2026 : +4 287 octets au total).
 */
function saleForMapReview(
  sale: AuctionSale,
  projections: readonly AiReviewProjectionReadModel[] | undefined,
  requestStatus: AiReviewRequestStatus,
  preview: boolean,
): ReviewedMapSale {
  // Public preview has its existing display contract. Authenticated map data
  // follows the same fail-closed guard as cards and fiches.
  if (preview || requestStatus === "disabled") return { ...sale, blocked: NOTHING_BLOCKED };

  const blocked = saleBlockedFields({
    aiReviewProjections: projections,
    aiReviewStatus: requestStatus,
  });
  const review = (fieldKey: AiReviewFieldKey) =>
    getAiReviewFieldResult(projections, fieldKey, requestStatus).blocked;
  const { type: typeBlocked, city: cityBlocked, date: dateBlocked, price: priceBlocked } = blocked;
  const surfaceBlocked = blocked.surface != null;
  const occupancyBlocked = review("property.occupancy_status");
  const roomsBlocked = review("property.rooms_count");
  const parkingBlocked = review("property.parking_count");
  const energyBlocked = AI_REVIEW_ENERGY_FIELD_KEYS.some(review);

  if (
    !typeBlocked &&
    !cityBlocked &&
    !dateBlocked &&
    !priceBlocked &&
    !surfaceBlocked &&
    !occupancyBlocked &&
    !roomsBlocked &&
    !parkingBlocked &&
    !energyBlocked
  ) {
    return { ...sale, blocked };
  }

  return {
    ...sale,
    blocked,
    // Le titre stocké peut redire le type ou la commune : comme sur la fiche, rien ne s'en déduit.
    ...(typeBlocked || cityBlocked ? { title: null } : {}),
    property_type: typeBlocked ? null : sale.property_type,
    city: cityBlocked ? null : sale.city,
    department: cityBlocked ? null : sale.department,
    postal_code: cityBlocked ? null : sale.postal_code,
    address: cityBlocked ? null : sale.address,
    tribunal_city: cityBlocked ? null : sale.tribunal_city,
    latitude: cityBlocked ? null : sale.latitude,
    longitude: cityBlocked ? null : sale.longitude,
    sale_date: dateBlocked ? null : sale.sale_date,
    starting_price_eur: priceBlocked ? null : sale.starting_price_eur,
    occupancy_status: occupancyBlocked ? null : sale.occupancy_status,
    rooms_count: roomsBlocked ? null : sale.rooms_count,
    bedrooms_count: roomsBlocked ? null : sale.bedrooms_count,
    parking_count: parkingBlocked ? null : sale.parking_count,
    ...(surfaceBlocked
      ? {
          surface_withheld: true,
          habitable_surface_m2: null,
          carrez_surface_m2: null,
          land_surface_m2: null,
          app_surface_m2: null,
          app_surface_kind: null,
          surface_scope: null,
          surface_source: null,
          surface_confidence: null,
          surface_evidence: null,
        }
      : {}),
    ...(energyBlocked
      ? {
          source_blocks: null,
          source_blocks_by_source: null,
          documents_rich: null,
        }
      : {}),
  };
}

export function MapPanel({
  locationCenter,
  initialViewport = null,
  geographicLabel,
  totalCount,
  mappablePointsTotal,
  preview = false,
  showDpeLegend = true,
  sales,
  hoveredSaleId,
  selectedSaleId,
  selectedSaleDetail = null,
  selectedSaleDetailLoading = false,
  isLoading,
  searchAsMove,
  aiReviewBySaleId,
  aiReviewStatus = "disabled",
  pepiteSaleIds,
  pepiteExposedSaleIds,
  onHover,
  onSelect,
  onDeselect,
  onViewportChange,
  onSearchAsMoveChange,
  onSearchViewport,
  onShowList,
}: MapPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapboxMap | null>(null);
  const [salePopup] = useState(createSalePopup);
  const onHoverRef = useRef(onHover);
  const onSelectRef = useRef(onSelect);
  const onDeselectRef = useRef(onDeselect);
  const onViewportChangeRef = useRef(onViewportChange);
  const mappedSalesByIdRef = useRef<Map<string, MappedSale>>(new Map());
  const hasUserInteractedRef = useRef(false);
  const mapGestureRef = useRef(false);
  const boundaryLabelRef = useRef<string | null>(null);
  const initialViewportRef = useRef(initialViewport);
  const geographicLabelRef = useRef(geographicLabel);
  // Cadrage de départ terminé : jusque-là, les positions émises ne sont pas des déplacements.
  const framingDoneRef = useRef(false);
  // Libellé de la recherche au moment où la zone de l'adresse a été restaurée : tant qu'il ne change
  // pas, ni le centre du lieu ni son contour ne recadrent la carte (la zone de l'adresse l'emporte).
  const restoredForLabelRef = useRef<string | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  // Chaque « Réessayer » relance le démarrage de la carte (téléchargement de Mapbox compris).
  const [attempt, setAttempt] = useState(0);
  const [boundary, setBoundary] = useState<GeographicBoundary | null>(null);
  const [boundaryLoading, setBoundaryLoading] = useState(false);
  const [viewportDirty, setViewportDirty] = useState(false);
  const accessToken = useMemo(() => getMapboxAccessToken(), []);
  const mapStyle = useMemo(() => getMapboxStyleUrl(), []);
  const displaySales = useMemo(
    () =>
      sales.map((sale) => {
        const reviewed = saleForMapReview(
          sale,
          aiReviewBySaleId?.[sale.id],
          aiReviewStatus,
          preview,
        );
        if (!pepiteSaleIds?.has(sale.id.toLowerCase())) return reviewed;
        return pepiteExposedSaleIds?.has(sale.id.toLowerCase())
          ? { ...reviewed, pepite: true, pepiteFloodExposed: true }
          : { ...reviewed, pepite: true };
      }),
    [aiReviewBySaleId, aiReviewStatus, pepiteExposedSaleIds, pepiteSaleIds, preview, sales],
  );
  const pepiteCount = useMemo(
    () => displaySales.filter((sale) => sale.pepite && hasCoordinates(sale)).length,
    [displaySales],
  );
  const pepiteExposedCount = useMemo(
    () =>
      displaySales.filter((sale) => sale.pepite && sale.pepiteFloodExposed && hasCoordinates(sale))
        .length,
    [displaySales],
  );
  const featureCollection = useMemo(
    () => buildMapboxSaleFeatureCollection(displaySales),
    [displaySales],
  );
  const featureCollectionRef = useRef(featureCollection);
  const hasStacks = useMemo(
    () => featureCollection.features.some((feature) => feature.properties.stackSize > 1),
    [featureCollection],
  );
  const geocodedSales = useMemo(() => displaySales.filter(hasCoordinates), [displaySales]);
  const reviewedDetail = useMemo(
    () =>
      selectedSaleDetail
        ? saleForMapReview(
            selectedSaleDetail,
            aiReviewBySaleId?.[selectedSaleDetail.id],
            aiReviewStatus,
            preview,
          )
        : null,
    [aiReviewBySaleId, aiReviewStatus, preview, selectedSaleDetail],
  );
  const popupAccess = useMemo<PopupAccess>(
    () => ({
      preview,
      analysisLocked: !showDpeLegend,
      detailLoading: selectedSaleDetailLoading,
    }),
    [preview, selectedSaleDetailLoading, showDpeLegend],
  );
  // Lus par les gestionnaires de clic de la carte, créés une seule fois avec elle (mis à jour par des
  // effets déclarés avant ceux qui les lisent : React les exécute dans l'ordre).
  const reviewedDetailRef = useRef(reviewedDetail);
  const popupAccessRef = useRef(popupAccess);
  const canToggleSearchAsMove = !preview && mapReady && (geocodedSales.length > 0 || searchAsMove);
  const activeId = hoveredSaleId ?? selectedSaleId;

  function markUserInteracted() {
    hasUserInteractedRef.current = true;
  }

  /** Bouton qui déplace la carte : son clic part avec le déplacement, qui compte donc comme geste. */
  function moveMapForUser(
    click: React.MouseEvent<HTMLButtonElement>,
    move: (map: MapboxMap, gesture: GestureEventData) => void,
  ) {
    const map = mapRef.current;
    if (map) move(map, { originalEvent: click.nativeEvent });
  }

  useEffect(() => {
    geographicLabelRef.current = geographicLabel;
  }, [geographicLabel]);

  useEffect(() => {
    onHoverRef.current = onHover;
  }, [onHover]);

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    onDeselectRef.current = onDeselect;
  }, [onDeselect]);

  useEffect(() => {
    onViewportChangeRef.current = onViewportChange;
  }, [onViewportChange]);

  useEffect(() => {
    mappedSalesByIdRef.current = new Map(geocodedSales.map((sale) => [sale.id, sale]));
  }, [geocodedSales]);

  useEffect(() => {
    featureCollectionRef.current = featureCollection;
  }, [featureCollection]);

  useEffect(() => {
    reviewedDetailRef.current = reviewedDetail;
    popupAccessRef.current = popupAccess;
  }, [popupAccess, reviewedDetail]);

  useEffect(() => {
    const label = geographicLabel?.trim() ?? "";
    boundaryLabelRef.current = null;
    setViewportDirty(false);

    if (!label) {
      setBoundary(null);
      setBoundaryLoading(false);
      return;
    }

    const controller = new AbortController();
    setBoundaryLoading(true);
    setBoundary(null);

    fetch(`/api/geographic-boundary?label=${encodeURIComponent(label)}`, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as { boundary?: GeographicBoundary | null };
      })
      .then((payload) => {
        if (!controller.signal.aborted) setBoundary(payload?.boundary ?? null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setBoundary(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBoundaryLoading(false);
      });

    return () => controller.abort();
  }, [geographicLabel]);

  useEffect(() => {
    if (!containerRef.current || !accessToken) return;
    let cancelled = false;
    let cleanup: (() => void) | undefined;
    framingDoneRef.current = false;
    restoredForLabelRef.current = null;
    // Le délai court dès le démarrage de l'effet, téléchargement de Mapbox compris : un réseau qui
    // ne répond pas laisse un message et « Réessayer », pas une roue qui tourne sans fin.
    const loadTimeout = window.setTimeout(() => {
      setMapError("Le chargement de la carte prend trop de temps.");
    }, 12_000);
    // Mapbox (plusieurs centaines de Ko) ne se charge que lorsque la carte s'affiche.
    import("mapbox-gl")
      .then((module) => {
        if (cancelled || !containerRef.current) return;
        mapboxRuntime = module.default;
        disableMapboxTelemetry(module.default);
        cleanup = startMap(module.default);
      })
      .catch(() => {
        if (cancelled) return;
        window.clearTimeout(loadTimeout);
        setMapError("Le téléchargement de la carte a échoué. Vérifiez votre connexion.");
      });
    return () => {
      cancelled = true;
      window.clearTimeout(loadTimeout);
      cleanup?.();
    };

    function startMap(runtime: typeof mapboxgl): (() => void) | undefined {
      if (!containerRef.current) return undefined;
      runtime.accessToken = accessToken;
      let map: MapboxMap;
      try {
        map = new runtime.Map({
          accessToken,
          container: containerRef.current,
          style: mapStyle,
          language: "fr",
          locale: mapboxLocaleFr("Carte interactive des annonces"),
          center: DEFAULT_MAP_CENTER,
          zoom: isMobileMap(containerRef.current) ? DEFAULT_MOBILE_MAP_ZOOM : DEFAULT_MAP_ZOOM,
          minZoom: MIN_MAP_ZOOM,
          maxZoom: MAX_MAP_ZOOM,
          attributionControl: true,
          pitchWithRotate: false,
          dragRotate: false,
          cooperativeGestures: false,
          // Moins de travail de rendu, même rendu à l'arrêt : pas de fondu des étiquettes
          // (300 ms de repeints après chaque déplacement) ni de copies du monde, que le zoom
          // minimal (4, France) ne laisse de toute façon jamais apparaître.
          fadeDuration: 0,
          renderWorldCopies: false,
          // Mapbox suit lui-même les `resize`, `orientationchange` et `fullscreenchange` de la
          // fenêtre et leur joint l'événement en `originalEvent` : tourner le téléphone passerait
          // pour un geste. Le ResizeObserver plus bas redimensionne déjà la carte.
          trackResize: false,
          // Le zoom par cadre (Maj + glisser) n'a pas d'`originalEvent` : il ne compterait pas comme
          // un geste.
          boxZoom: false,
        });
      } catch {
        setMapError("La carte n’a pas pu démarrer sur cet appareil.");
        return;
      }

      mapRef.current = map;

      const emitViewport = () => {
        onViewportChangeRef.current({
          bounds: boundsFromMap(map),
          zoom: Number(map.getZoom().toFixed(2)),
          initial: !framingDoneRef.current,
        });
      };

      // Une erreur n'est bloquante que tant que la carte n'a pas chargé : ensuite, une tuile en
      // échec (réseau coupé, quota) laisse une carte qui fonctionne, et « load » ne revient pas
      // pour effacer le bandeau.
      let loaded = false;
      const handleMapError = (event: mapboxgl.ErrorEvent) => {
        if (!loaded && event.error?.message) setMapError(event.error.message);
      };

      map.on("load", () => {
        loaded = true;
        window.clearTimeout(loadTimeout);
        setMapError(null);
        addSalesLayers(map, featureCollection);
        addBoundaryLayers(map, boundary);
        if (!hasUserInteractedRef.current) {
          const viewport = initialViewportRef.current;
          if (viewport) {
            // Zone de l'adresse (lien partagé, rechargement, « Retour ») : la carte s'y cadre tout de suite.
            fitViewportOnMap(map, viewport);
            restoredForLabelRef.current = geographicLabelRef.current?.trim() ?? "";
          } else {
            centerMapOnFrance(map, false, containerRef.current);
          }
        }
        // Le cadrage de départ (et les positions émises jusque-là) n'est pas un déplacement de la personne.
        emitViewport();
        framingDoneRef.current = true;
        setMapReady(true);
      });
      // Seul signe d'un geste : l'`originalEvent` que Mapbox joint à `movestart`. Ses gestionnaires
      // (glisser, molette, double-clic, pincement, clavier) l'y mettent, et les déplacements demandés
      // par la personne (boutons, regroupement) lui transmettent leur événement d'origine. Les
      // déplacements du code (`easeTo`, `fitBounds`, `map.resize()`) n'en portent pas. `movestart`
      // couvre aussi le défilement au clavier, qui n'émet ni `dragstart` ni `zoomstart`.
      map.on("movestart", (event) => {
        if (!event.originalEvent) return;
        markUserInteracted();
        mapGestureRef.current = true;
      });
      // Mapbox émet toujours `moveend` juste après `zoomend` : un seul écouteur suffit.
      map.on("moveend", () => {
        emitViewport();
        if (mapGestureRef.current) {
          setViewportDirty(true);
          mapGestureRef.current = false;
        }
      });
      map.on("error", handleMapError);

      const handlePointEnter = (event: MapLayerMouseEvent) => {
        map.getCanvas().style.cursor = "pointer";
        const [saleId] = saleIdsAt(event);
        if (saleId) onHoverRef.current(saleId);
      };

      const handlePointLeave = () => {
        map.getCanvas().style.cursor = "";
        onHoverRef.current(null);
      };

      const salesAt = (saleIds: readonly string[]) =>
        groupedSales(featureCollectionRef.current, mappedSalesByIdRef.current, saleIds);

      const showSales = (groups: SaleGroups) => {
        const [sale, ...others] = groups.flat();
        if (!sale) return;
        if (others.length > 0) {
          salePopup.openStack(map, groups, popupAccessRef.current);
          onDeselectRef.current();
          return;
        }
        onSelectRef.current(sale.id);
        salePopup.open(
          map,
          sale,
          salePopupHtml(sale, reviewedDetailRef.current, popupAccessRef.current),
        );
      };

      const handlePointClick = (event: MapLayerMouseEvent) => {
        const groups = salesAt(saleIdsAt(event));
        if (groups.length === 0) return;
        event.preventDefault();
        showSales(groups);
      };

      const handleClusterEnter = () => {
        map.getCanvas().style.cursor = "pointer";
      };

      const handleClusterLeave = () => {
        map.getCanvas().style.cursor = "";
      };

      const handleClusterClick = (event: MapMouseEvent) => {
        openCluster(map, event, MAX_MAP_ZOOM, (saleId) => showSales(salesAt([saleId])));
      };

      map.on("mouseenter", SALE_HIT_LAYER_ID, handlePointEnter);
      map.on("mouseleave", SALE_HIT_LAYER_ID, handlePointLeave);
      map.on("click", SALE_HIT_LAYER_ID, handlePointClick);
      map.on("mouseenter", CLUSTER_LAYER_ID, handleClusterEnter);
      map.on("mouseleave", CLUSTER_LAYER_ID, handleClusterLeave);
      map.on("click", CLUSTER_LAYER_ID, handleClusterClick);

      // Un simple appui ne déplace pas la carte : il empêche seulement un cadrage de départ tardif
      // d'écraser ce que la personne a commencé ; le geste, lui, se lit sur `movestart`.
      const canvas = map.getCanvas();
      canvas.addEventListener("pointerdown", markUserInteracted, { passive: true });
      canvas.addEventListener("wheel", markUserInteracted, { passive: true });
      canvas.addEventListener("touchstart", markUserInteracted, { passive: true });

      const observer = new ResizeObserver(() => {
        map.resize();
        emitViewport();
      });
      observer.observe(containerRef.current!);

      return () => {
        observer.disconnect();
        canvas.removeEventListener("pointerdown", markUserInteracted);
        canvas.removeEventListener("wheel", markUserInteracted);
        canvas.removeEventListener("touchstart", markUserInteracted);
        salePopup.close();
        map.remove();
        mapRef.current = null;
        setMapReady(false);
      };
    }
    // Mapbox owns the imperative instance; data and callbacks are updated through refs/effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, mapStyle, attempt]);

  function retryMap() {
    setMapError(null);
    setAttempt((value) => value + 1);
  }

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    setSalesData(map, featureCollection);
  }, [featureCollection, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    setBoundaryData(map, boundary);
  }, [boundary, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    updateActiveLayer(map, activeId);
  }, [activeId, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const sale = selectedSaleId ? mappedSalesByIdRef.current.get(selectedSaleId) : undefined;
    // Vente absente de la carte : l'effet suivant ferme la fenêtre.
    if (!sale) return;
    // La sélection (clic sur la carte ou choix dans la liste) ne déplace pas la carte : la fenêtre
    // s'ouvre sur place. Déjà ouverte par le clic pour cette vente, elle n'est pas recréée.
    if (salePopup.isOpenFor(sale.id)) return;
    salePopup.open(
      map,
      sale,
      salePopupHtml(sale, reviewedDetailRef.current, popupAccessRef.current),
    );
  }, [mapReady, salePopup, selectedSaleId]);

  useEffect(() => {
    if (!mapReady) return;
    if (selectedSaleId && mappedSalesByIdRef.current.has(selectedSaleId)) return;
    salePopup.closeSale();
  }, [geocodedSales, mapReady, salePopup, selectedSaleId]);

  // Les lignes de carte ou les droits changent : la liste ouverte est recalculée, et redessinée
  // seulement si ce qu'elle affiche change (un nouveau tableau des mêmes ventes ne la touche pas).
  useEffect(() => {
    if (!mapReady) return;
    salePopup.updateStack(
      (saleIds) => groupedSales(featureCollection, mappedSalesByIdRef.current, saleIds),
      popupAccess,
    );
  }, [featureCollection, geocodedSales, mapReady, popupAccess, salePopup]);

  // La ligne de carte, la fiche détaillée, la relecture ou les droits changent : la fenêtre ouverte se
  // met à jour sur place.
  useEffect(() => {
    if (!mapReady || !selectedSaleId || !salePopup.isOpenFor(selectedSaleId)) return;
    const sale = geocodedSales.find((candidate) => candidate.id === selectedSaleId);
    if (sale) salePopup.setHtml(salePopupHtml(sale, reviewedDetail, popupAccess));
  }, [geocodedSales, mapReady, popupAccess, reviewedDetail, salePopup, selectedSaleId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (restoredForLabelRef.current !== null) {
      if ((geographicLabelRef.current?.trim() ?? "") === restoredForLabelRef.current) return;
      restoredForLabelRef.current = null;
    }
    if (locationCenter && isInMetropolitanFrance(locationCenter.lat, locationCenter.lng))
      map.easeTo({
        center: [locationCenter.lng, locationCenter.lat],
        zoom: locationCenter.zoom ?? 10,
        duration: 500,
      });
    else centerMapOnFrance(map, true, containerRef.current);
  }, [locationCenter, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !boundary || !geographicLabel?.trim()) return;
    if (restoredForLabelRef.current !== null) {
      if (geographicLabel.trim() === restoredForLabelRef.current) return;
      restoredForLabelRef.current = null;
    }
    const boundaryKey = `${geographicLabel.trim()}:${boundary.label}:${boundary.level}`;
    if (boundaryLabelRef.current === boundaryKey) return;
    boundaryLabelRef.current = boundaryKey;
    map.fitBounds(boundary.bbox, {
      duration: hasUserInteractedRef.current ? 420 : 0,
      maxZoom: boundary.level === "commune" ? 13 : boundary.level === "department" ? 9 : 7,
      padding: isMobileMap(containerRef.current) ? MOBILE_FIT_PADDING : FIT_PADDING,
    });
    setViewportDirty(false);
  }, [boundary, geographicLabel, mapReady]);

  if (!accessToken) {
    return (
      <div className="relative h-full min-h-[28rem] overflow-hidden bg-surface-tint">
        <MapFallback
          message="La carte est indisponible. Vous pouvez continuer à consulter les annonces dans la liste."
          onShowList={onShowList}
        />
      </div>
    );
  }

  return (
    <div className="relative h-full min-h-[28rem] overflow-hidden bg-surface-tint">
      <div
        ref={containerRef}
        role="region"
        aria-label="Carte des annonces"
        data-testid="mapbox-map-panel"
        className="!absolute !inset-0 !h-full !w-full"
      />

      {mapError ? (
        <MapFallback
          message="La carte n’a pas pu charger. Les annonces restent accessibles dans la liste."
          onShowList={onShowList}
          onRetry={retryMap}
        />
      ) : null}

      {!mapError && (isLoading || !mapReady) ? (
        <div className="pointer-events-none absolute inset-x-0 top-16 z-20 grid place-items-center">
          <div
            role="status"
            className="inline-flex items-center gap-2 rounded-md border border-line bg-white px-4 py-3 text-sm font-semibold text-brand-navy shadow-lg"
          >
            <LoaderCircle className="h-4 w-4 animate-spin text-brand-navy" />
            {!mapReady ? "Chargement de la carte" : "Mise à jour de la carte"}
          </div>
        </div>
      ) : null}

      {!isLoading && mapReady && geocodedSales.length === 0 ? (
        <div className="absolute left-4 top-16 z-20 max-w-xs rounded-md border border-line bg-white/95 p-3 text-sm font-semibold text-ink-strong shadow-lg backdrop-blur">
          Aucune coordonnée disponible pour les résultats affichés.
        </div>
      ) : null}

      <div className="absolute left-4 top-4 z-30 flex max-w-[calc(100%-6rem)] flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        {boundary ? (
          <div
            className="inline-flex items-center gap-2 rounded-md border border-line bg-white/95 px-3 py-2 text-xs font-semibold text-brand-navy shadow-lg backdrop-blur"
            data-testid="map-boundary-label"
          >
            <MapPin className="h-4 w-4 text-brand-navy" />
            <span>{boundary.label}</span>
            <span className="font-medium text-ink-soft">
              {" · "}
              {boundary.level === "commune"
                ? "commune"
                : boundary.level === "department"
                  ? "département"
                  : "région"}
            </span>
            <a
              href={boundary.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="font-semibold text-brand-navy underline underline-offset-2"
            >
              source officielle
            </a>
          </div>
        ) : boundaryLoading ? (
          <span className="rounded-md border border-line-soft bg-white/95 px-3 py-2 text-xs font-semibold text-ink-soft shadow-lg backdrop-blur">
            Recherche du contour officiel…
          </span>
        ) : null}
        {!preview ? (
          <>
            {onSearchViewport && !searchAsMove && viewportDirty ? (
              <button
                type="button"
                data-testid="search-map-viewport"
                onClick={() => {
                  onSearchViewport();
                  setViewportDirty(false);
                }}
                className="inline-flex min-h-11 items-center gap-2 rounded-full border border-brand-navy bg-ink-black px-3 py-1.5 text-left text-sm font-semibold leading-tight text-white shadow-lg transition-colors hover:bg-brand-navy focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
              >
                <MapIcon className="h-4 w-4" />
                Rechercher dans cette zone
              </button>
            ) : null}
          </>
        ) : (
          <span className="rounded-md bg-white px-3 py-2 text-caption font-semibold text-brand-navy shadow-lg">
            Positions approximatives · annonces de cette page
          </span>
        )}
      </div>

      <div className="absolute right-4 top-4 z-30 flex flex-col overflow-hidden rounded-md border border-line-soft bg-white shadow-lg">
        <MapIconButton
          label="Zoomer"
          onClick={(event) =>
            moveMapForUser(event, (map, gesture) => map.zoomIn({ duration: 240 }, gesture))
          }
        >
          <Plus className="h-4 w-4" />
        </MapIconButton>
        <MapIconButton
          label="Dézoomer"
          onClick={(event) =>
            moveMapForUser(event, (map, gesture) => map.zoomOut({ duration: 240 }, gesture))
          }
          separated
        >
          <Minus className="h-4 w-4" />
        </MapIconButton>
      </div>

      <div className="absolute right-4 top-32 z-30 flex flex-col gap-2">
        <MapControlButton
          icon={Navigation}
          label="Cadrer les biens"
          onClick={(event) =>
            moveMapForUser(event, (map, gesture) =>
              fitSalesOnMap(map, geocodedSales, containerRef.current, gesture),
            )
          }
        />
        <MapControlButton
          icon={MapIcon}
          label="Voir la France"
          onClick={(event) =>
            moveMapForUser(event, (map, gesture) =>
              centerMapOnFrance(map, true, containerRef.current, gesture),
            )
          }
        />
      </div>

      {/* Encart blanc au bas de la carte (maquette /sales validée) : ce que la carte montre, la
          légende (vente, vente survolée, regroupement…) et la case « Rechercher en déplaçant la
          carte ». Il flotte au-dessus de la carte, donc porte l'ombre. Il laisse dessous la place de
          l'attribution de Mapbox. */}
      <div
        data-testid="map-legend-panel"
        className="absolute inset-x-4 bottom-9 z-30 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md bg-white px-3.5 py-2.5 text-caption text-ink-strong shadow-lg"
      >
        <div className="min-w-0 flex-[1_1_16rem]">
          <p className="text-xs text-ink-soft">
            {mappablePointsTotal != null && mappablePointsTotal > geocodedSales.length
              ? `${geocodedSales.length.toLocaleString("fr-FR")} biens affichés sur ${mappablePointsTotal.toLocaleString("fr-FR")} : précisez vos filtres ou activez « Rechercher en déplaçant la carte »`
              : `${geocodedSales.length.toLocaleString("fr-FR")} annonces situées${
                  totalCount != null && totalCount > geocodedSales.length
                    ? ` sur ${totalCount.toLocaleString("fr-FR")} résultats${preview ? " · positions approximatives de cette page" : ""}`
                    : ""
                }`}
            <span className="sr-only">
              {pepiteCount > 0
                ? ` Dont ${pepiteCount} pépite${pepiteCount > 1 ? "s" : ""}, repérée${pepiteCount > 1 ? "s" : ""} par un anneau doré épais et un pictogramme.`
                : ""}
              {pepiteExposedCount > 0
                ? ` Parmi elles, ${pepiteExposedCount} ${pepiteExposedCount > 1 ? "sont" : "est"} dans le périmètre d’un plan de prévention des risques d’inondation : zonage à vérifier.`
                : ""}
            </span>
          </p>
          <MapLegend pepiteCount={pepiteCount} hasStacks={hasStacks} preview={preview} />
        </div>
        {!preview ? (
          <button
            type="button"
            onClick={() => {
              if (!canToggleSearchAsMove) return;
              markUserInteracted();
              onSearchAsMoveChange(!searchAsMove);
              setViewportDirty(false);
            }}
            disabled={!canToggleSearchAsMove}
            aria-pressed={searchAsMove}
            className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-1 text-left text-sm font-semibold leading-tight text-brand-navy focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft disabled:cursor-not-allowed disabled:opacity-60"
          >
            {/* Une case à cocher dessinée : l'état est porté par aria-pressed (et par la coche), le
                libellé reste fixe et peut passer à la ligne. */}
            <span
              aria-hidden="true"
              className={`grid size-[18px] shrink-0 place-items-center rounded-sm border-2 border-brand-navy ${
                searchAsMove ? "bg-brand-navy text-white" : "bg-white"
              }`}
            >
              {searchAsMove ? <Check className="size-4" strokeWidth={3} /> : null}
            </span>
            <span>Rechercher en déplaçant la carte</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

function centerMapOnFrance(
  map: MapboxMap,
  animate: boolean,
  container: HTMLDivElement | null,
  gesture?: GestureEventData,
) {
  map.fitBounds(
    FRANCE_BOUNDS,
    {
      duration: animate ? 480 : 0,
      padding: isMobileMap(container) ? 18 : 28,
    },
    gesture,
  );
}

/** Cadre la carte sur la zone de l'adresse, sans animation (la personne retrouve sa recherche telle quelle). */
function fitViewportOnMap(map: MapboxMap, viewport: ViewportBounds) {
  map.fitBounds(
    [
      [viewport.west, viewport.south],
      [viewport.east, viewport.north],
    ],
    { duration: 0, padding: 0 },
  );
}

/** « Cadrer les biens » : animé, demandé par la personne. */
function fitSalesOnMap(
  map: MapboxMap,
  sales: MappedSale[],
  container: HTMLDivElement | null,
  gesture: GestureEventData,
) {
  // Seuls les points plausiblement en métropole servent au cadrage (jamais l'Afrique du Nord).
  const points = framingPoints(sales);
  const duration = 520;
  const padding = isMobileMap(container) ? MOBILE_FIT_PADDING : FIT_PADDING;

  if (points.length === 0) {
    centerMapOnFrance(map, true, container, gesture);
    return;
  }

  if (points.length === 1) {
    const [sale] = points;
    map.easeTo(
      {
        center: [sale.longitude, sale.latitude],
        zoom: 12,
        duration,
      },
      gesture,
    );
    return;
  }

  const bounds = new mapboxRuntime!.LngLatBounds();
  points.forEach((sale) => bounds.extend([sale.longitude, sale.latitude]));
  map.fitBounds(
    bounds,
    {
      duration,
      maxZoom: MAX_FIT_ZOOM,
      padding,
    },
    gesture,
  );
}

function boundsFromMap(map: MapboxMap): ViewportBounds {
  const bounds = map.getBounds();
  if (!bounds) {
    return { north: 51.5, south: 41, east: 9.7, west: -5.6 };
  }

  return {
    north: bounds.getNorth(),
    south: bounds.getSouth(),
    east: bounds.getEast(),
    west: bounds.getWest(),
  };
}

/** Ventes des points visés par `saleIds` (piles comprises), groupées par position, en lignes de carte. */
function groupedSales(
  collection: MapboxSaleFeatureCollection,
  rowsById: ReadonlyMap<string, MappedSale>,
  saleIds: readonly string[],
): MappedSale[][] {
  return saleIdsByPosition(collection, saleIds)
    .map((ids) => ids.flatMap((saleId) => rowsById.get(saleId) ?? []))
    .filter((group) => group.length > 0);
}

/**
 * La fenêtre de la carte : une seule à la fois. Elle montre une vente, qui suit la sélection, ou la
 * liste des ventes d'un point, qui suit les lignes de carte. Elle se place sur la ligne de carte,
 * jamais sur la fiche détaillée.
 */
function createSalePopup() {
  let popup: mapboxgl.Popup | null = null;
  let shown:
    | { kind: "sale"; saleId: string }
    | { kind: "stack"; saleIds: string[]; stack: SaleStackPopup }
    | null = null;
  const replace = (at: MappedSale) => {
    popup?.remove();
    popup = new mapboxRuntime!.Popup({
      closeButton: true,
      closeOnClick: true,
      // Au-dessus des boutons flottants du cadre (`z-30`), qui couvraient sa croix sur téléphone.
      className: "immo-mapbox-popup z-40",
      maxWidth: "340px",
      offset: 18,
    }).setLngLat([at.longitude, at.latitude]);
    return popup;
  };
  const close = () => {
    popup?.remove();
    popup = null;
    shown = null;
  };
  return {
    isOpenFor: (id: string) =>
      shown?.kind === "sale" && shown.saleId === id && popup?.isOpen() === true,
    open(map: MapboxMap, sale: MappedSale, html: string) {
      replace(sale).setHTML(html).addTo(map);
      shown = { kind: "sale", saleId: sale.id };
    },
    openStack(map: MapboxMap, groups: SaleGroups, access: PopupAccess) {
      const stack = openSaleStackPopup(replace(groups[0][0]), map, groups, access);
      shown = { kind: "stack", saleIds: groups.flat().map((sale) => sale.id), stack };
    },
    /** Recalcule la liste ouverte avec `groupsOf` (ses ventes d'après les lignes de carte du moment). */
    updateStack(groupsOf: (saleIds: readonly string[]) => SaleGroups, access: PopupAccess) {
      if (shown?.kind !== "stack" || popup?.isOpen() !== true) return;
      const groups = groupsOf(shown.saleIds);
      if (shown.stack.update(groups, access)) {
        shown.saleIds = groups.flat().map((sale) => sale.id);
      } else close();
    },
    setHtml(html: string) {
      popup?.setHTML(html);
    },
    /** Ferme la bulle d'une vente ; une liste ne dépend pas de la sélection. */
    closeSale() {
      if (shown?.kind === "sale") close();
    },
    close,
  };
}

function isMobileMap(node: HTMLDivElement | null) {
  return node != null && node.clientWidth > 0 && node.clientWidth < 640;
}

function MapIconButton({
  children,
  label,
  onClick,
  separated,
}: {
  children: React.ReactNode;
  label: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  separated?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`grid h-11 w-11 cursor-pointer place-items-center text-brand-navy transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft ${
        separated ? "border-t border-line-soft" : ""
      }`}
      aria-label={label}
      title={label}
    >
      {children}
    </button>
  );
}

function MapControlButton({
  icon: Icon,
  label,
  onClick,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="grid h-11 w-11 cursor-pointer place-items-center rounded-md border border-line-soft bg-white text-brand-navy shadow-lg transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
      aria-label={label}
      title={label}
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}
