"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type SyntheticEvent,
} from "react";
import dynamic from "next/dynamic";
import ImageOff from "lucide-react/dist/esm/icons/image-off.js";
import { canOptimizeListingPhoto } from "@/lib/listing-photo-source";
import type { PhotoMirrorDisplay } from "@/lib/photo-mirror";
import { cn } from "@/lib/utils";
import { formInPoints } from "./photo-points";
import points from "./photo-points.module.css";

// `loading` : sans lui, la première photo montée tard suspend la page entière (voir `WhenNear`).
const Image = dynamic(() => import("next/image"), { loading: () => null });

const DEFAULT_SIZES = "(max-width: 767px) calc(100vw - 32px), (max-width: 1280px) 50vw, 720px";

type Props = Omit<ComponentProps<"img">, "src" | "alt"> & {
  src: string;
  alt: string;
  compactFallback?: boolean;
  /**
   * Notre copie de la photo (WebP déjà à la bonne taille), essayée en premier et servie telle
   * quelle, sans l'optimiseur. Si elle échoue, `src` (la source) prend le relais comme avant.
   */
  mirror?: PhotoMirrorDisplay | null;
  /**
   * La photo est attendue sur la trame de points du site et s'y forme si elle arrive après l'affichage.
   * Dans le HTML du serveur, elle reste visible sans JavaScript.
   */
  inPoints?: boolean;
  /** Called only when the original source has failed, after optimizer fallback. */
  onOriginalError?: () => void;
};

export function ListingPhoto(props: Props) {
  return <Photo key={`${props.src}|${props.mirror?.src ?? ""}`} {...props} />;
}

function Photo({
  src,
  alt,
  onError,
  onOriginalError,
  compactFallback = false,
  mirror,
  inPoints = false,
  className,
  onLoad,
  width,
  height,
  srcSet,
  sizes,
  ...props
}: Props) {
  /** Dans le HTML du serveur, rien ne dit encore si la photo est là : elle n'est pas retenue. */
  const [arrival, setArrival] = useState<"unknown" | "awaited" | "arrived">("unknown");
  const [failed, setFailed] = useState(false);
  const [originalOnly, setOriginalOnly] = useState(false);
  const [mirrorFailed, setMirrorFailed] = useState(false);
  const showMirror = Boolean(mirror) && !mirrorFailed;
  const optimized = canOptimizeListingPhoto(src) && !originalOnly;
  const imageRef = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const image = imageRef.current;
    if (image?.complete && !image.naturalWidth) {
      if (showMirror) setMirrorFailed(true);
      else if (optimized) setOriginalOnly(true);
      else {
        setFailed(true);
        onOriginalError?.();
      }
    }
  }, [onOriginalError, optimized, showMirror]);
  // Quand l'élément est posé, et non dans un effet : `next/image` s'hydrate après ce composant.
  const attach = useCallback(
    (image: HTMLImageElement | null) => {
      imageRef.current = image;
      if (!inPoints || !image) return;
      const next = image.complete ? "arrived" : "awaited";
      setArrival((current) => (current === "unknown" ? next : current));
    },
    [inPoints],
  );

  if (failed) {
    return (
      <span
        role={alt ? "img" : undefined}
        aria-label={alt ? `${alt} : indisponible` : undefined}
        aria-hidden={alt ? undefined : true}
        className="flex h-full min-h-20 w-full items-center justify-center bg-muted px-4 text-center text-sm text-foreground"
      >
        {compactFallback ? <ImageOff className="h-4 w-4" aria-hidden /> : "Photo indisponible"}
      </span>
    );
  }

  const imageProps = {
    ...props,
    src,
    alt,
    ref: attach,
    className: cn(
      className,
      inPoints && points.photo,
      inPoints && arrival !== "arrived" && points.expected,
      arrival === "awaited" && points.held,
    ),
    onLoad: (event: SyntheticEvent<HTMLImageElement>) => {
      if (arrival === "awaited") {
        formInPoints(event.currentTarget);
        setArrival("arrived");
      }
      onLoad?.(event);
    },
    onError: (event: SyntheticEvent<HTMLImageElement>) => {
      if (showMirror) {
        // Étage 1 perdu : on retombe sur la source, comme si la copie n'avait jamais existé.
        setMirrorFailed(true);
        return;
      }
      if (optimized) setOriginalOnly(true);
      else {
        setFailed(true);
        onOriginalError?.();
      }
      onError?.(event);
    },
  };

  if (showMirror && mirror) {
    return (
      <img
        {...imageProps}
        key="mirror"
        src={mirror.src}
        srcSet={mirror.srcSet}
        width={width}
        height={height}
        sizes={sizes ?? DEFAULT_SIZES}
      />
    );
  }

  return optimized ? (
    <span className="relative block h-full w-full">
      <Image
        {...imageProps}
        fill
        sizes={sizes ?? DEFAULT_SIZES}
        loading={props.loading ?? (props.fetchPriority === "high" ? "eager" : "lazy")}
      />
    </span>
  ) : (
    <img {...imageProps} width={width} height={height} srcSet={srcSet} sizes={sizes} />
  );
}
