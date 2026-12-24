"use client";

import "mapbox-gl/dist/mapbox-gl.css";
import { useEffect, useEffectEvent, useId, useRef, useState, type CSSProperties } from "react";
import type * as MapboxGL from "mapbox-gl";
import type { ParcelOutlines } from "@/lib/land-parcel-outline";
import { disableMapboxTelemetry, getMapboxAccessToken, mapboxLocaleFr } from "@/lib/mapbox";
import styles from "./CadastralNeighborhoodMap.module.css";

const IGN_ATTRIBUTION =
  '<a href="https://www.ign.fr/" target="_blank" rel="noopener noreferrer">© IGN</a> / <a href="https://cartes.gouv.fr/" target="_blank" rel="noopener noreferrer">Géoplateforme</a>';
const WMS_ENDPOINT = "https://data.geopf.fr/wms-r/wms?";
const DEFAULT_ZOOM = 17;
const GESTURE_CAPTURE = { capture: true, passive: true } as const;
const OUTLINE_SOURCE = "sale-parcels";
const OUTLINE_COLOR = "#1f6f4a";
const OUTLINE_FILL_PERCENT = 16;
// La légende reprend la couleur et l'opacité des contours dessinés sur la carte.
const OUTLINE_LEGEND_STYLE = {
  "--outline-color": OUTLINE_COLOR,
  "--outline-fill": `rgb(${hexChannels(OUTLINE_COLOR)} / ${OUTLINE_FILL_PERCENT}%)`,
} as CSSProperties;

type MapStatus = { kind: "loading" } | { kind: "ready" } | { kind: "error"; message: string };

const LOADING: MapStatus = { kind: "loading" };
const READY: MapStatus = { kind: "ready" };
const NO_POINT: MapStatus = {
  kind: "error",
  message: "Aucun point de carte exploitable n’est disponible.",
};
const MAP_FAILED: MapStatus = {
  kind: "error",
  message: "Le plan cadastral n’a pas pu être chargé pour le moment.",
};
const IGN_DOWN: MapStatus = {
  kind: "error",
  message: "Les services cartographiques IGN sont momentanément indisponibles.",
};

type LoadedMap = {
  map: MapboxGL.Map;
  mapboxgl: typeof MapboxGL.default;
  /** Cadre sur les contours s'il y en a, sinon sur le point, et relance le contrôle IGN. */
  frame: (bounds: ParcelOutlines["bounds"] | null, center: [number, number]) => void;
};

export type CadastralNeighborhoodMapProps = {
  lat: number;
  lng: number;
  address: string;
  pointKind: "listing" | "address" | "street" | "parcel-centroid";
  /** Parcels of the land report: drawn, and the map is framed on them. */
  outlines?: ParcelOutlines | null;
};

export function CadastralNeighborhoodMap({
  lat,
  lng,
  address,
  pointKind,
  outlines = null,
}: CadastralNeighborhoodMapProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const [loaded, setLoaded] = useState<LoadedMap | null>(null);
  const [loadStatus, setLoadStatus] = useState<MapStatus>(LOADING);
  // An outline replaces the indicative point: the marker would sit at the parcel's centre.
  const showMarker = !outlines;
  const headingId = useId();
  const hasValidCoordinates = isValidCoordinates(lat, lng);
  const status = hasValidCoordinates ? loadStatus : NO_POINT;
  const addressLabel = address.trim() || "Adresse fournie";
  const pointLabel =
    pointKind === "parcel-centroid"
      ? "Centre de parcelle indicatif"
      : pointKind === "street"
        ? "Repère de rue indicatif"
        : "Point d’adresse indicatif";
  const currentCenter = useEffectEvent((): [number, number] => [lng, lat]);

  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || !hasValidCoordinates) return;

    let cancelled = false;
    let map: MapboxGL.Map | null = null;
    let checkTimer: number | null = null;
    let mapLoaded = false;
    const allowPageScroll = () => map?.setCooperativeGestures(true);
    const allowWheelZoom = () => map?.setCooperativeGestures(false);

    void import("mapbox-gl")
      .then((module) => {
        if (cancelled || !container.isConnected) return;

        const mapboxgl = module.default;
        disableMapboxTelemetry(mapboxgl);
        const accessToken = getMapboxAccessToken();
        if (accessToken) mapboxgl.accessToken = accessToken;

        const mapOptions: MapboxGL.MapboxOptions = {
          attributionControl: true,
          center: currentCenter(),
          container,
          cooperativeGestures: true,
          dragRotate: false,
          locale: mapboxLocaleFr("Plan cadastral du quartier"),
          maxZoom: 19,
          minZoom: 13,
          renderWorldCopies: false,
          style: buildMapStyle(),
          zoom: DEFAULT_ZOOM,
        };

        if (accessToken) mapOptions.accessToken = accessToken;

        const mapInstance = new mapboxgl.Map(mapOptions);
        map = mapInstance;
        // Au doigt, un doigt fait défiler la page et deux déplacent la carte. Ce même réglage de
        // Mapbox imposerait Ctrl à la molette : il est donc remis selon le geste qui arrive, avant
        // que la carte ne le reçoive (un écran tactile peut aussi avoir une souris).
        container.addEventListener("touchstart", allowPageScroll, GESTURE_CAPTURE);
        container.addEventListener("wheel", allowWheelZoom, GESTURE_CAPTURE);
        mapInstance.addControl(
          new mapboxgl.NavigationControl({ visualizePitch: false }),
          "top-right",
        );
        mapInstance.addControl(
          new mapboxgl.ScaleControl({ maxWidth: 120, unit: "metric" }),
          "bottom-left",
        );

        // Les tuiles viennent du flux WMS de l'IGN, qui répond toujours (tuile vide hors
        // couverture) : on ne signale une panne que si les deux couches restent muettes.
        const checkIgn = () => {
          checkTimer = window.setTimeout(() => {
            if (cancelled) return;
            if (
              !mapInstance.isSourceLoaded("ign-base") ||
              !mapInstance.isSourceLoaded("ign-cadastre")
            ) {
              setLoadStatus(IGN_DOWN);
            }
          }, 6000);
        };
        const frame: LoadedMap["frame"] = (bounds, center) => {
          if (bounds) {
            mapInstance.fitBounds(bounds, { padding: 56, maxZoom: 18.5, duration: 0 });
          } else {
            mapInstance.jumpTo({ center, zoom: DEFAULT_ZOOM, bearing: 0, pitch: 0 });
          }
          // Le recadrage demande de nouvelles tuiles : un contrôle lancé avant tomberait pendant
          // leur chargement, sur une connexion lente. Il repart donc de zéro une fois la carte au
          // repos (`idle` attend, comme `load`, que toutes les tuiles soient arrivées).
          if (checkTimer != null) window.clearTimeout(checkTimer);
          checkTimer = null;
          mapInstance.off("idle", checkIgn);
          mapInstance.once("idle", checkIgn);
        };

        mapInstance.on("load", () => {
          if (cancelled) return;
          mapLoaded = true;
          setLoadStatus(READY);
          // Le premier cadrage suit aussitôt (effet de caméra) et lance le premier contrôle.
          setLoaded({ map: mapInstance, mapboxgl, frame });
        });

        mapInstance.on("error", (event) => {
          if (cancelled || mapLoaded) return;
          const message = event.error?.message ?? "";
          if (message.includes("/wms-r/wms") || message.includes("ign-")) {
            setLoadStatus(IGN_DOWN);
          }
        });
      })
      .catch(() => {
        if (!cancelled) setLoadStatus(MAP_FAILED);
      });

    return () => {
      cancelled = true;
      if (checkTimer != null) window.clearTimeout(checkTimer);
      container.removeEventListener("touchstart", allowPageScroll, GESTURE_CAPTURE);
      container.removeEventListener("wheel", allowWheelZoom, GESTURE_CAPTURE);
      map?.remove();
      setLoaded(null);
      setLoadStatus(LOADING);
    };
  }, [hasValidCoordinates]);

  useEffect(() => {
    if (!loaded || !showMarker) return;
    const { map, mapboxgl } = loaded;

    const markerElement = document.createElement("button");
    markerElement.type = "button";
    markerElement.className = styles.marker;
    markerElement.setAttribute("aria-label", pointLabel);
    markerElement.title = pointLabel;

    const markerPulse = document.createElement("span");
    markerPulse.className = styles.markerPulse;
    markerPulse.setAttribute("aria-hidden", "true");

    const markerDot = document.createElement("span");
    markerDot.className = styles.markerDot;
    markerDot.setAttribute("aria-hidden", "true");
    markerElement.append(markerPulse, markerDot);

    const marker = new mapboxgl.Marker({ element: markerElement, anchor: "center" })
      .setLngLat([lng, lat])
      .setPopup(
        new mapboxgl.Popup({ closeButton: true, offset: 18 }).setText(
          `${pointLabel} · ${addressLabel}`,
        ),
      )
      .addTo(map);
    return () => {
      marker.remove();
    };
  }, [addressLabel, lat, lng, loaded, pointLabel, showMarker]);

  useEffect(() => {
    loaded?.frame(outlines?.bounds ?? null, [lng, lat]);
  }, [lat, lng, loaded, outlines]);

  useEffect(() => {
    const source = loaded?.map.getSource(OUTLINE_SOURCE) as MapboxGL.GeoJSONSource | undefined;
    source?.setData(outlineFeatures(outlines));
  }, [loaded, outlines]);

  return (
    <section className={styles.root} aria-labelledby={headingId}>
      <div className={styles.header}>
        <div>
          <p className={styles.eyebrow}>Plan du quartier</p>
          <h4 id={headingId} className={styles.title}>
            Parcelles cadastrales autour de l’adresse
          </h4>
          <p className={styles.address}>{addressLabel}</p>
        </div>
        <span className={styles.sourcePill}>IGN · PCI</span>
      </div>

      <div className={styles.mapFrame}>
        <div
          ref={mapContainerRef}
          className={styles.mapCanvas}
          role="region"
          aria-label={`Plan cadastral autour de ${addressLabel}`}
        />

        {status.kind !== "ready" && (
          <div
            className={styles.status}
            role={status.kind === "error" ? "alert" : "status"}
            aria-live="polite"
          >
            {status.kind === "loading" && <span className={styles.spinner} aria-hidden="true" />}
            <p>
              {status.kind === "loading"
                ? "Chargement du plan cadastral du quartier…"
                : status.message}
            </p>
            {status.kind === "error" && (
              <a
                className={styles.fallbackLink}
                href="https://www.cadastre.gouv.fr/scpc/accueil.do"
                target="_blank"
                rel="noreferrer"
              >
                Ouvrir le cadastre officiel
              </a>
            )}
          </div>
        )}
      </div>

      <div className={styles.legend} role="group" aria-label="Légende du plan">
        {showMarker ? (
          <span>
            <i className={styles.legendPoint} aria-hidden="true" /> {pointLabel}
          </span>
        ) : null}
        {outlines ? (
          <span>
            <i
              className={styles.legendOutline}
              style={OUTLINE_LEGEND_STYLE}
              data-confirmed={outlines.confirmed ? "true" : "false"}
              aria-hidden="true"
            />{" "}
            {outlines.confirmed ? "Parcelle citée dans l’annonce" : "Parcelle probable"}
          </span>
        ) : null}
        <span>
          <i className={styles.legendParcel} aria-hidden="true" /> Limites cadastrales
        </span>
      </div>
    </section>
  );
}

function buildMapStyle(): MapboxGL.StyleSpecification {
  return {
    version: 8,
    sources: {
      "ign-base": {
        type: "raster",
        tiles: [buildIgnWmsTileUrl("GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2")],
        tileSize: 256,
        attribution: IGN_ATTRIBUTION,
      },
      "ign-cadastre": {
        type: "raster",
        tiles: [buildIgnWmsTileUrl("CADASTRALPARCELS.PARCELLAIRE_EXPRESS")],
        tileSize: 256,
        attribution: IGN_ATTRIBUTION,
      },
      [OUTLINE_SOURCE]: { type: "geojson", data: outlineFeatures(null) },
    },
    layers: [
      { id: "ign-base", type: "raster", source: "ign-base", minzoom: 0, maxzoom: 19 },
      {
        id: "ign-cadastre",
        type: "raster",
        source: "ign-cadastre",
        minzoom: 0,
        maxzoom: 19,
        paint: { "raster-opacity": 0.78 },
      },
      {
        id: `${OUTLINE_SOURCE}-fill`,
        type: "fill",
        source: OUTLINE_SOURCE,
        paint: { "fill-color": OUTLINE_COLOR, "fill-opacity": OUTLINE_FILL_PERCENT / 100 },
      },
      {
        id: `${OUTLINE_SOURCE}-confirmed`,
        type: "line",
        source: OUTLINE_SOURCE,
        filter: ["==", ["get", "confirmed"], true],
        paint: { "line-color": OUTLINE_COLOR, "line-width": 3 },
      },
      {
        id: `${OUTLINE_SOURCE}-probable`,
        type: "line",
        source: OUTLINE_SOURCE,
        filter: ["==", ["get", "confirmed"], false],
        paint: { "line-color": OUTLINE_COLOR, "line-width": 2.5, "line-dasharray": [2, 1.5] },
      },
    ],
  };
}

function outlineFeatures(outlines: ParcelOutlines | null) {
  return {
    type: "FeatureCollection",
    features: (outlines?.outlines ?? []).map((outline) => ({
      type: "Feature",
      properties: { label: outline.label, confirmed: outline.confirmed },
      geometry: outline.geometry,
    })),
  } as Parameters<MapboxGL.GeoJSONSource["setData"]>[0];
}

/** « #1f6f4a » → « 31 111 74 », pour écrire la même couleur en `rgb()` avec une opacité. */
function hexChannels(hex: string) {
  return [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16)).join(" ");
}

function buildIgnWmsTileUrl(layer: string) {
  return `${WMS_ENDPOINT}SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${encodeURIComponent(
    layer,
  )}&STYLES=normal&FORMAT=image/png&TRANSPARENT=true&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256`;
}

function isValidCoordinates(lat: number, lng: number) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}
