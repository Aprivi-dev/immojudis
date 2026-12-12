"use client";

import "mapbox-gl/dist/mapbox-gl.css";
import { useEffect, useId, useRef, useState } from "react";
import type * as MapboxGL from "mapbox-gl";
import type mapboxgl from "mapbox-gl";
import type { ParcelOutlines } from "@/lib/land-parcel-outline";
import { disableMapboxTelemetry, getMapboxAccessToken, mapboxLocaleFr } from "@/lib/mapbox";
import styles from "./CadastralNeighborhoodMap.module.css";

const IGN_ATTRIBUTION =
  '<a href="https://www.ign.fr/" target="_blank" rel="noopener noreferrer">© IGN</a> / <a href="https://cartes.gouv.fr/" target="_blank" rel="noopener noreferrer">Géoplateforme</a>';
const WMS_ENDPOINT = "https://data.geopf.fr/wms-r/wms?";
const DEFAULT_ZOOM = 17;

type MapStatus = "loading" | "ready" | "error";

export type CadastralNeighborhoodMapProps = {
  lat: number;
  lng: number;
  address: string;
  pointKind: "listing" | "address" | "street" | "parcel-centroid";
  /** Parcels of the land report: drawn, and the map is framed on them. */
  outlines?: ParcelOutlines | null;
};

const OUTLINE_SOURCE = "sale-parcels";

export function CadastralNeighborhoodMap({
  lat,
  lng,
  address,
  pointKind,
  outlines = null,
}: CadastralNeighborhoodMapProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapboxGL.Map | null>(null);
  const runtimeRef = useRef<typeof mapboxgl | null>(null);
  // Dernier point reçu, lu à la création de la carte ; ses changements ensuite déplacent la caméra.
  const centerRef = useRef<[number, number]>([lng, lat]);
  const [mapReady, setMapReady] = useState(false);
  // An outline replaces the indicative point: the marker would sit at the parcel's centre.
  const showMarker = !outlines;
  const headingId = useId();
  const hasValidCoordinates = isValidCoordinates(lat, lng);
  const [status, setStatus] = useState<MapStatus>(hasValidCoordinates ? "loading" : "error");
  const [errorMessage, setErrorMessage] = useState<string | null>(
    hasValidCoordinates ? null : "Aucun point de carte exploitable n’est disponible.",
  );
  const addressLabel = address.trim() || "Adresse fournie";
  const pointLabel =
    pointKind === "parcel-centroid"
      ? "Centre de parcelle indicatif"
      : pointKind === "street"
        ? "Repère de rue indicatif"
        : "Point d’adresse indicatif";

  useEffect(() => {
    centerRef.current = [lng, lat];
  }, [lat, lng]);

  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    let cancelled = false;
    let map: MapboxGL.Map | null = null;
    let checkTimer: number | null = null;
    let mapLoaded = false;

    if (!hasValidCoordinates) {
      setStatus("error");
      setErrorMessage("Aucun point de carte exploitable n’est disponible.");
      return;
    }

    setStatus("loading");
    setErrorMessage(null);

    void import("mapbox-gl")
      .then((module) => {
        if (cancelled || !container.isConnected) return;

        const mapboxgl = module.default;
        runtimeRef.current = mapboxgl;
        disableMapboxTelemetry(mapboxgl);
        const accessToken = getMapboxAccessToken();
        if (accessToken) mapboxgl.accessToken = accessToken;

        try {
          const mapOptions: MapboxGL.MapboxOptions = {
            attributionControl: true,
            center: centerRef.current,
            container,
            dragRotate: false,
            locale: mapboxLocaleFr("Plan cadastral du quartier"),
            maxZoom: 19,
            minZoom: 13,
            renderWorldCopies: false,
            style: buildIgnStyle(),
            zoom: DEFAULT_ZOOM,
          };

          if (accessToken) mapOptions.accessToken = accessToken;

          const mapInstance = new mapboxgl.Map(mapOptions);
          map = mapInstance;
          mapRef.current = mapInstance;
          mapInstance.addControl(
            new mapboxgl.NavigationControl({ visualizePitch: false }),
            "top-right",
          );
          mapInstance.addControl(
            new mapboxgl.ScaleControl({ maxWidth: 120, unit: "metric" }),
            "bottom-left",
          );

          mapInstance.on("load", () => {
            if (cancelled) return;
            mapLoaded = true;
            setStatus("ready");
            setMapReady(true);
            // Les tuiles viennent du flux WMS de l'IGN, qui répond toujours (tuile vide hors
            // couverture) : on ne signale une panne que si les deux couches restent muettes.
            checkTimer = window.setTimeout(() => {
              if (cancelled) return;
              if (
                !mapInstance.isSourceLoaded("ign-base") ||
                !mapInstance.isSourceLoaded("ign-cadastre")
              ) {
                setStatus("error");
                setErrorMessage(
                  "Les services cartographiques IGN sont momentanément indisponibles.",
                );
              }
            }, 6000);
          });

          mapInstance.on("error", (event) => {
            if (cancelled || mapLoaded) return;
            const message = event.error?.message ?? "";
            if (message.includes("/wms-r/wms") || message.includes("ign-")) {
              setStatus("error");
              setErrorMessage("Les services cartographiques IGN sont momentanément indisponibles.");
            }
          });
        } catch {
          setStatus("error");
          setErrorMessage("Le plan cadastral n’a pas pu être chargé pour le moment.");
        }
      })
      .catch(() => {
        if (cancelled) return;
        setStatus("error");
        setErrorMessage("Le plan cadastral n’a pas pu être chargé pour le moment.");
      });

    return () => {
      cancelled = true;
      if (checkTimer != null) window.clearTimeout(checkTimer);
      map?.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, [hasValidCoordinates]);

  useEffect(() => {
    const map = mapRef.current;
    const mapboxgl = runtimeRef.current;
    if (!map || !mapboxgl || !mapReady || !showMarker) return;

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
  }, [addressLabel, lat, lng, mapReady, pointLabel, showMarker]);

  useEffect(() => {
    const map = mapRef.current;
    // Avec des contours, c'est leur cadrage (fitBounds, plus bas) qui place la caméra.
    if (!map || !mapReady || outlines) return;
    map.jumpTo({ center: [lng, lat], zoom: DEFAULT_ZOOM });
  }, [lat, lng, mapReady, outlines]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const existing = map.getSource(OUTLINE_SOURCE) as MapboxGL.GeoJSONSource | undefined;
    if (!outlines) {
      existing?.setData({ type: "FeatureCollection", features: [] });
      return;
    }
    const data = {
      type: "FeatureCollection",
      features: outlines.outlines.map((outline) => ({
        type: "Feature",
        properties: { label: outline.label, confirmed: outline.confirmed },
        geometry: outline.geometry,
      })),
    } as Parameters<MapboxGL.GeoJSONSource["setData"]>[0];
    if (existing) {
      existing.setData(data);
    } else {
      map.addSource(OUTLINE_SOURCE, { type: "geojson", data });
      map.addLayer({
        id: `${OUTLINE_SOURCE}-fill`,
        type: "fill",
        source: OUTLINE_SOURCE,
        paint: { "fill-color": "#1f6f4a", "fill-opacity": 0.16 },
      });
      map.addLayer({
        id: `${OUTLINE_SOURCE}-confirmed`,
        type: "line",
        source: OUTLINE_SOURCE,
        filter: ["==", ["get", "confirmed"], true],
        paint: { "line-color": "#1f6f4a", "line-width": 3 },
      });
      map.addLayer({
        id: `${OUTLINE_SOURCE}-probable`,
        type: "line",
        source: OUTLINE_SOURCE,
        filter: ["==", ["get", "confirmed"], false],
        paint: { "line-color": "#1f6f4a", "line-width": 2.5, "line-dasharray": [2, 1.5] },
      });
    }
    map.fitBounds(outlines.bounds, { padding: 56, maxZoom: 18.5, duration: 0 });
  }, [mapReady, outlines]);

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

        {status !== "ready" && (
          <div
            className={styles.status}
            role={status === "error" ? "alert" : "status"}
            aria-live="polite"
          >
            {status === "loading" && <span className={styles.spinner} aria-hidden="true" />}
            <p>
              {status === "loading"
                ? "Chargement du plan cadastral du quartier…"
                : (errorMessage ?? "Le plan cadastral n’est pas disponible pour le moment.")}
            </p>
            {status === "error" && (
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

function buildIgnStyle(): MapboxGL.StyleSpecification {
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
    ],
  };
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
