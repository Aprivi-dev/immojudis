"use client";

import "mapbox-gl/dist/mapbox-gl.css";
import { useEffect, useRef, useState } from "react";
import type { ComponentType } from "react";
import type * as MapboxGL from "mapbox-gl";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { usePrefersReducedMotion } from "@/hooks/use-media-query";
import { disableMapboxTelemetry, getMapboxAccessToken, mapboxLocaleFr } from "@/lib/mapbox";
import {
  mapboxPreviewCamera,
  mapboxPreviewLoadingLabel,
  mapboxPreviewModeLabel,
  type MapboxPreviewMode,
} from "@/lib/mapbox-preview";

const PREVIEW_DEGREES_PER_SECOND = 3.5;
const PREVIEW_MAX_DEGREES = 720;
const PREVIEW_MAX_FPS = 30;

type PreviewStatus = "idle" | "loading" | "ready" | "missing" | "error" | "unconfigured";

type MapboxPreviewButtonProps = {
  mode: MapboxPreviewMode;
  lat?: number | null;
  lng?: number | null;
  label: string;
  title: string;
  description: string;
  ariaLabel: string;
  icon: ComponentType<{ className?: string }>;
  className?: string;
};

export function MapboxPreviewButton({
  mode,
  lat,
  lng,
  label,
  title,
  description,
  ariaLabel,
  icon: Icon,
  className,
}: MapboxPreviewButtonProps) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" data-mapbox-mode={mode} className={className}>
          <Icon className="h-4 w-4" aria-hidden />
          <span>{label}</span>
          <span className="sr-only"> — {ariaLabel}</span>
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[94vh] w-[calc(100vw-1rem)] max-w-6xl gap-0 overflow-hidden border-white/10 bg-night p-0 text-white shadow-2xl sm:rounded-lg">
        <DialogHeader className="border-b border-white/10 bg-night px-4 py-3 pr-12 text-left sm:px-5">
          <DialogTitle className="text-base text-white">
            {title || mapboxPreviewModeLabel(mode)}
          </DialogTitle>
          <DialogDescription className="mt-1 text-xs leading-relaxed text-white/65 sm:text-sm">
            {description}
          </DialogDescription>
          <div className="mt-3 flex flex-wrap gap-2">
            <span className="rounded-md border border-white/12 bg-white/8 px-2.5 py-1 text-xs font-semibold text-white/78">
              {mode === "aerial3d" ? "Relief satellite" : "Carte 3D du quartier"}
            </span>
            <span className="rounded-md border border-white/12 bg-white/8 px-2.5 py-1 text-xs font-semibold text-white/78">
              Navigation libre
            </span>
            <span className="rounded-md border border-white/12 bg-white/8 px-2.5 py-1 text-xs font-semibold text-white/78">
              Repère du bien
            </span>
          </div>
        </DialogHeader>
        <MapboxPreviewCanvas
          active={open}
          mode={mode}
          lat={lat}
          lng={lng}
          title={description || title}
        />
      </DialogContent>
    </Dialog>
  );
}

function MapboxPreviewCanvas({
  active,
  mode,
  lat,
  lng,
  title,
}: {
  active: boolean;
  mode: MapboxPreviewMode;
  lat?: number | null;
  lng?: number | null;
  title: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<PreviewStatus>("idle");
  const reducedMotion = usePrefersReducedMotion();
  // La rotation, lancée au chargement de la carte, suit la préférence sans recréer la carte.
  const reducedMotionRef = useRef(reducedMotion);
  const syncRotationRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    reducedMotionRef.current = reducedMotion;
    syncRotationRef.current?.();
  }, [reducedMotion]);
  const token = getMapboxAccessToken();
  const coordinateLabel =
    lat != null && lng != null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : null;

  useEffect(() => {
    const container = containerRef.current;
    if (!active || !container) return;

    if (!token) {
      setStatus("unconfigured");
      return;
    }

    if (lat == null || lng == null) {
      setStatus("missing");
      return;
    }

    let frameId = 0;
    let previous = performance.now();
    let removeRotationListeners: (() => void) | null = null;
    let cancelled = false;
    let mapLoaded = false;
    let map: MapboxGL.Map | null = null;
    let marker: MapboxGL.Marker | null = null;
    const camera = mapboxPreviewCamera(mode);
    setStatus("loading");

    void import("mapbox-gl")
      .then((module) => {
        if (cancelled || !container.isConnected) return;

        const mapboxgl = module.default;
        disableMapboxTelemetry(mapboxgl);
        mapboxgl.accessToken = token;

        map = new mapboxgl.Map({
          accessToken: token,
          antialias: true,
          bearing: camera.bearing,
          center: [lng, lat],
          container,
          dragRotate: true,
          locale: mapboxLocaleFr(mapboxPreviewModeLabel(mode)),
          pitch: camera.pitch,
          pitchWithRotate: true,
          style: camera.style,
          zoom: camera.zoom,
        });

        const markerElement = document.createElement("span");
        markerElement.className =
          "relative flex h-7 w-7 items-center justify-center rounded-full border border-white/80 bg-white shadow-[0_12px_28px_rgba(0,0,0,0.35)]";

        const markerPulse = document.createElement("span");
        markerPulse.className =
          "absolute h-7 w-7 rounded-full bg-brand-navy/20 shadow-[0_0_0_10px_rgba(15,118,110,0.14)]";
        markerElement.appendChild(markerPulse);

        const markerDot = document.createElement("span");
        markerDot.className = "relative h-3.5 w-3.5 rounded-full bg-brand-navy";
        markerElement.appendChild(markerDot);

        marker = new mapboxgl.Marker({ element: markerElement, anchor: "center" })
          .setLngLat([lng, lat])
          .setPopup(new mapboxgl.Popup({ offset: 18, closeButton: false }).setText(title))
          .addTo(map);

        map.addControl(new mapboxgl.NavigationControl({ visualizePitch: true }), "top-right");
        map.addControl(
          new mapboxgl.ScaleControl({ maxWidth: 120, unit: "metric" }),
          "bottom-right",
        );

        const handleLoad = () => {
          if (!map) return;
          if (camera.terrain && !map.getSource("immojudis-mapbox-preview-dem")) {
            map.addSource("immojudis-mapbox-preview-dem", {
              type: "raster-dem",
              url: "mapbox://mapbox.mapbox-terrain-dem-v1",
              tileSize: 512,
              maxzoom: 14,
            });
            map.setTerrain({ source: "immojudis-mapbox-preview-dem", exaggeration: 1.15 });
          }

          if (mode === "aerial3d") {
            // Rotation lente : 30 images/s au plus, deux tours au plus, jamais en mouvement réduit
            // (suivi en direct) ni onglet masqué. La boucle ne tourne que quand tout cela est réuni.
            let rotated = 0;
            const animate = (now: number) => {
              if (!map) return;
              frameId = window.requestAnimationFrame(animate);
              if (now - previous < 1000 / PREVIEW_MAX_FPS - 1) return;
              const degrees = Math.min((now - previous) / 1000, 0.08) * PREVIEW_DEGREES_PER_SECOND;
              previous = now;
              rotated += degrees;
              map.rotateTo((map.getBearing() + degrees) % 360, { duration: 0 });
              if (rotated >= PREVIEW_MAX_DEGREES) stopRotation();
            };
            const stopRotation = () => {
              if (frameId) window.cancelAnimationFrame(frameId);
              frameId = 0;
            };
            const syncRotation = () => {
              const wanted =
                !reducedMotionRef.current && !document.hidden && rotated < PREVIEW_MAX_DEGREES;
              if (!wanted) stopRotation();
              else if (!frameId) {
                previous = performance.now();
                frameId = window.requestAnimationFrame(animate);
              }
            };
            syncRotationRef.current = syncRotation;
            document.addEventListener("visibilitychange", syncRotation);
            removeRotationListeners = () => {
              syncRotationRef.current = null;
              document.removeEventListener("visibilitychange", syncRotation);
            };
            syncRotation();
          }

          mapLoaded = true;
          setStatus("ready");
        };

        const handleError = () => {
          // Une tuile manquante n'empêche pas l'aperçu ; seule une carte jamais chargée est en erreur.
          if (!cancelled && !mapLoaded) setStatus("error");
        };
        // Perdu, le contexte WebGL ne dessine plus rien ; Mapbox redessine s'il est rendu.
        const handleContextLost = () => {
          if (!cancelled) setStatus("error");
        };
        const handleContextRestored = () => {
          if (!cancelled && mapLoaded) setStatus("ready");
        };

        map.on("load", () => {
          // Levée dans un événement, une exception échappe au `catch` de la promesse ci-dessous.
          try {
            handleLoad();
          } catch {
            setStatus("error");
          }
        });
        map.on("error", handleError);
        map.on("webglcontextlost", handleContextLost);
        map.on("webglcontextrestored", handleContextRestored);
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });

    return () => {
      cancelled = true;
      if (frameId) window.cancelAnimationFrame(frameId);
      removeRotationListeners?.();
      marker?.remove();
      map?.remove();
      setStatus("idle");
    };
  }, [active, lat, lng, mode, title, token]);

  if (lat == null || lng == null) {
    return <MapboxPreviewStatus mode={mode} status="missing" />;
  }

  return (
    <div className="relative h-[68vh] min-h-[21rem] bg-night">
      <div
        ref={containerRef}
        className="h-full w-full"
        aria-label={mapboxPreviewModeLabel(mode)}
        aria-hidden={status !== "ready"}
      />
      {status === "ready" && (
        <div className="pointer-events-none absolute bottom-8 left-3 right-24 flex flex-col gap-2 sm:bottom-3 sm:right-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-sm rounded-lg border border-white/12 bg-night/82 px-3 py-2 text-white shadow-lg backdrop-blur">
            <p className="text-xs font-semibold text-white/58">{mapboxPreviewModeLabel(mode)}</p>
            <p className="mt-1 truncate text-sm font-semibold">{title}</p>
          </div>
          {coordinateLabel && (
            <div className="hidden w-fit rounded-md border border-white/12 bg-night/82 px-3 py-1.5 text-xs font-semibold tabular-nums text-white/75 shadow-lg backdrop-blur sm:block">
              {coordinateLabel}
            </div>
          )}
        </div>
      )}
      {status !== "ready" && <MapboxPreviewStatus mode={mode} status={status} overlay />}
    </div>
  );
}

function MapboxPreviewStatus({
  mode,
  status,
  overlay = false,
}: {
  mode: MapboxPreviewMode;
  status: PreviewStatus;
  overlay?: boolean;
}) {
  return (
    <div
      className={
        overlay
          ? "absolute inset-0 flex items-center justify-center bg-night px-6 text-center text-white"
          : "relative flex h-[68vh] min-h-[22rem] items-center justify-center bg-night px-6 text-center text-white"
      }
    >
      <div className="max-w-sm">
        <p className="text-sm font-semibold">{statusLabel(status, mode)}</p>
        <p className="mt-2 text-xs leading-relaxed text-white/70">{statusDescription(status)}</p>
      </div>
    </div>
  );
}

function statusLabel(status: PreviewStatus, mode: MapboxPreviewMode) {
  if (status === "loading") return mapboxPreviewLoadingLabel(mode);
  if (status === "missing" || status === "unconfigured" || status === "error") {
    return "Aperçu indisponible";
  }
  return "Préparation de l'aperçu...";
}

function statusDescription(status: PreviewStatus) {
  if (status === "missing") {
    return "Les coordonnées ne sont pas disponibles pour cette annonce.";
  }
  if (status === "unconfigured" || status === "error") {
    return "Cet aperçu ne peut pas être affiché pour le moment.";
  }
  return "L'encart s'affiche ici sans ouvrir de nouvel onglet.";
}
