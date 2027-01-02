"use client";

import { ListingPhoto } from "@/components/ListingPhoto";
import { useEffect, useRef, useState } from "react";
import type { UIEvent } from "react";
import dynamic from "next/dynamic";
import ArrowLeft from "lucide-react/dist/esm/icons/arrow-left.js";
import ArrowRight from "lucide-react/dist/esm/icons/arrow-right.js";
import Camera from "lucide-react/dist/esm/icons/camera.js";
import MapPin from "lucide-react/dist/esm/icons/map-pin.js";
import { MapboxPreviewButton } from "@/components/MapboxPreviewButton";
import { StreetViewDialog } from "@/components/StreetViewDialog";
import { PhotoCredit, PhotoCredits } from "@/components/PhotoCredit";
import { SaleVisual } from "@/components/SaleVisual";
import { AerialOrbitHero } from "@/components/sale-detail/AerialOrbitHero";
import { getMapboxAccessToken } from "@/lib/mapbox";
import { hasReliableBuildingPosition } from "@/lib/building-position";
import { aerialOrbitTarget } from "@/lib/sale-aerial-orbit";
import { listingCoordinates } from "@/lib/sale-listing";
import { photoCredit } from "@/lib/photo-credit";
import { photoMirrorForCard, photoMirrorForDetail } from "@/lib/photo-mirror";
import { propertyImages } from "@/lib/sale-media";
import {
  getAiReviewFieldResult,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";
import styles from "./SaleDetailPropertyIdentity.module.css";

const PhotoCarouselDialog = dynamic(
  () => import("@/components/PhotoCarouselDialog").then((module) => module.PhotoCarouselDialog),
  { ssr: false },
);

export function PropertyIdentity({
  sale,
  title,
  aiReviewProjections = null,
  aiReviewStatus = "ready",
  publicDemo = false,
}: {
  sale: AuctionSale;
  /** Titre de la fiche (`saleDetailTitle`) : il nomme les photos, la galerie et la vue aérienne. */
  title: string;
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus?: AiReviewRequestStatus;
  /** Page d'exemple : la vue aérienne reste une image fixe, la carte animée n'est jamais chargée. */
  publicDemo?: boolean;
}) {
  const images = propertyImages(sale.media);
  // La source d'une photo est l'hôte de son URL d'ORIGINE (jamais celui de notre copie).
  const creditOf = (index: number) => photoCredit(images[index]?.url, sale);
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
  // Vignettes dont la photo ne s'est pas chargée : sans aucune vignette valide, le bloc disparaît.
  const [failedThumbnails, setFailedThumbnails] = useState<ReadonlySet<number>>(() => new Set());
  const markThumbnailFailed = (index: number) =>
    setFailedThumbnails((current) => (current.has(index) ? current : new Set(current).add(index)));
  const thumbnailIndexes = images.slice(0, 4).map((_, index) => index);
  const allThumbnailsFailed =
    thumbnailIndexes.length > 0 && thumbnailIndexes.every((index) => failedThumbnails.has(index));
  const [mobilePhotoIndex, setMobilePhotoIndex] = useState(0);
  const mobileCarouselRef = useRef<HTMLDivElement>(null);
  // Visuel choisi par le visiteur ou imposé par `?visuel=photos|vue` (lu après l'affichage : la page
  // reste statique) ; `clicked` : le choix vient d'un geste, qui vaut demande de chargement de la carte.
  const [chosen, setChosen] = useState<"photos" | "vue" | null>(null);
  const [clicked, setClicked] = useState(false);
  useEffect(() => {
    const forced = new URLSearchParams(window.location.search).get("visuel");
    if (forced === "photos" || forced === "vue") setChosen(forced);
  }, []);
  const cityReview = getAiReviewFieldResult(aiReviewProjections, "property.city", aiReviewStatus);
  const address = [sale.address, sale.postal_code, sale.city].filter(Boolean).join(", ");
  const mapLocation = cityReview.blocked ? null : listingCoordinates(sale);
  const eligibleOrbit = mapLocation && getMapboxAccessToken() ? aerialOrbitTarget(sale) : null;
  // Avec deux photos ou plus, les photos viennent d'abord ; avec une seule photo (ou aucune), la vue
  // aérienne passe devant quand la position est sûre, et la photo devient une vignette sous le visuel.
  // Le sélecteur « Photos / Vue 360° » laisse le choix quand les deux existent.
  const selectable = Boolean(eligibleOrbit && images[0]);
  const view = !eligibleOrbit
    ? "photos"
    : !images[0]
      ? "vue"
      : (chosen ?? (images.length > 1 ? "photos" : "vue"));
  const orbitTarget = view === "vue" ? eligibleOrbit : null;
  // Une fois la vue 360° affichée, elle reste montée (masquée quand « Photos » est choisi) : la
  // démonter puis la remonter relancerait un chargement Mapbox facturé à chaque bascule. Tant
  // qu'elle n'a jamais été affichée, elle n'est pas montée et rien n'est chargé.
  const [orbitSeen, setOrbitSeen] = useState(false);
  if (orbitTarget && !orbitSeen) setOrbitSeen(true);

  const handleMobileCarouselScroll = (event: UIEvent<HTMLDivElement>) => {
    const carousel = event.currentTarget;
    if (!carousel.clientWidth) return;
    const nextIndex = Math.round(carousel.scrollLeft / carousel.clientWidth);
    setMobilePhotoIndex(Math.min(Math.max(nextIndex, 0), images.length - 1));
  };

  const goToMobilePhoto = (nextIndex: number) => {
    const carousel = mobileCarouselRef.current;
    if (!carousel || !images.length) return;
    const clampedIndex = Math.min(Math.max(nextIndex, 0), images.length - 1);
    carousel.scrollTo({ left: clampedIndex * carousel.clientWidth, behavior: "smooth" });
    setMobilePhotoIndex(clampedIndex);
  };

  const photosWord = `photo${images.length > 1 ? "s" : ""}`;

  return (
    <div className={styles.pane}>
      <div className={styles.stage}>
        {eligibleOrbit && (orbitTarget || orbitSeen) ? (
          <div hidden={!orbitTarget}>
            <AerialOrbitHero
              target={eligibleOrbit}
              title={title}
              publicDemo={publicDemo}
              startImmediately={clicked}
              className={styles.fill}
            />
          </div>
        ) : null}
        {orbitTarget ? null : images[0] ? (
          <>
            <div
              ref={mobileCarouselRef}
              role="region"
              aria-roledescription="carrousel"
              aria-label={`Photos de ${title}`}
              onScroll={handleMobileCarouselScroll}
              className={styles.carousel}
            >
              {images.map((image, index) => (
                <button
                  key={`${image.url}-${index}`}
                  type="button"
                  onClick={() => setGalleryIndex(index)}
                  aria-label={`Ouvrir la photo ${index + 1} sur ${images.length}`}
                >
                  <ListingPhoto
                    src={image.url}
                    mirror={photoMirrorForDetail(image.mirror)}
                    alt={
                      index === 0
                        ? `Photo principale de ${title}`
                        : `Photo ${index + 1} de ${title}`
                    }
                    inPoints
                    className={styles.photo}
                    loading={index === 0 ? "eager" : "lazy"}
                    fetchPriority={index === 0 ? "high" : "low"}
                    decoding="async"
                    draggable={false}
                    referrerPolicy="strict-origin-when-cross-origin"
                  />
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setGalleryIndex(0)}
              className={styles.desktopPhoto}
              aria-label="Ouvrir la galerie photos"
            >
              <ListingPhoto
                src={images[0].url}
                mirror={photoMirrorForDetail(images[0].mirror)}
                fetchPriority="high"
                alt={`Photo principale de ${title}`}
                inPoints
                className={styles.photo}
                referrerPolicy="strict-origin-when-cross-origin"
              />
            </button>
          </>
        ) : (
          <SaleVisual
            sale={sale}
            title={title}
            reliablePosition={hasReliableBuildingPosition(sale)}
            eager
          />
        )}
      </div>

      {orbitTarget && images[0] && !allThumbnailsFailed ? (
        <div className={styles.thumbnails}>
          {images.slice(0, 4).map((image, index) => {
            const hidden = images.length - 4;
            const last = index === 3 && hidden > 0;
            return (
              <button
                key={`${image.url}-${index}`}
                type="button"
                onClick={() => setGalleryIndex(index)}
                aria-label={
                  last
                    ? `Ouvrir la photo ${index + 1}, ${hidden} autre${hidden > 1 ? "s" : ""} dans la galerie`
                    : `Ouvrir la photo ${index + 1}`
                }
              >
                <ListingPhoto
                  src={image.url}
                  mirror={photoMirrorForCard(image.mirror)}
                  alt={`Photo ${index + 1} de ${title}`}
                  compactFallback
                  inPoints
                  className={styles.photo}
                  loading="lazy"
                  referrerPolicy="strict-origin-when-cross-origin"
                  onOriginalError={() => markThumbnailFailed(index)}
                />
                {last ? (
                  <span className={styles.more} aria-hidden>
                    +{hidden}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {mapLocation || images[0] ? (
        <div className={`on-dark halftone ${styles.bar}`}>
          {selectable ? (
            <div role="group" aria-label="Visuel du bien" className={styles.views}>
              {(["photos", "vue"] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  aria-pressed={view === choice}
                  onClick={() => {
                    setChosen(choice);
                    setClicked(true);
                  }}
                  className="point-tab"
                >
                  {choice === "photos" ? "Photos" : "Vue 360°"}
                </button>
              ))}
            </div>
          ) : null}
          {orbitTarget && images[0] && !allThumbnailsFailed ? (
            <>
              <p className={styles.credit}>Photos de l’annonce</p>
              <button type="button" onClick={() => setGalleryIndex(0)} className="text-action">
                <Camera className="h-4 w-4" aria-hidden />
                {images.length > 1 ? `Voir les ${images.length} photos` : "Voir la photo"}
              </button>
            </>
          ) : null}
          {images[0] && !orbitTarget ? (
            <button
              type="button"
              onClick={() => setGalleryIndex(mobilePhotoIndex)}
              className="text-action"
              // The name contains the visible text at every breakpoint (WCAG 2.5.3).
              aria-label={`Ouvrir la galerie de ${images.length} ${photosWord}, photo ${mobilePhotoIndex + 1} / ${images.length}`}
            >
              <Camera className="h-4 w-4" aria-hidden />
              <span className="md:hidden" aria-live="polite">
                {mobilePhotoIndex + 1} / {images.length}
              </span>
              <span className="hidden md:inline">
                {images.length} {photosWord}
              </span>
            </button>
          ) : null}
          {images.length > 1 && !orbitTarget ? (
            <div className={styles.arrows}>
              <button
                type="button"
                onClick={() => goToMobilePhoto(mobilePhotoIndex - 1)}
                disabled={mobilePhotoIndex === 0}
                aria-label="Photo précédente"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => goToMobilePhoto(mobilePhotoIndex + 1)}
                disabled={mobilePhotoIndex === images.length - 1}
                aria-label="Photo suivante"
              >
                <ArrowRight className="h-4 w-4" aria-hidden />
              </button>
            </div>
          ) : null}
          {mapLocation && (images[0] || orbitTarget) ? (
            <>
              <StreetViewDialog target={{ ...mapLocation, address }} className="text-action" />
              <MapboxPreviewButton
                mode="streetLevel"
                lat={mapLocation.lat}
                lng={mapLocation.lng}
                label="Quartier 3D"
                title="Vue 3D du quartier"
                description={address || "Adresse de l'annonce"}
                ariaLabel="Afficher la vue 3D Mapbox du quartier"
                icon={MapPin}
                className="text-action"
              />
            </>
          ) : null}
          {orbitTarget && images[0] && !allThumbnailsFailed ? (
            // Une entrée par source des vignettes encore affichées : la photo 1 ne crédite pas les autres.
            <PhotoCredits
              credits={thumbnailIndexes
                .filter((index) => !failedThumbnails.has(index))
                .map((index) => creditOf(index))}
              className={styles.credit}
            />
          ) : images[0] && !orbitTarget ? (
            // Sur grand écran la photo affichée est la principale ; sur mobile, celle du carrousel.
            <PhotoCredit credit={creditOf(mobilePhotoIndex)} className={styles.credit} />
          ) : null}
        </div>
      ) : null}

      {galleryIndex != null ? (
        <PhotoCarouselDialog
          images={images.map((image, index) => ({
            id: `${image.url}-${index}`,
            url: image.url,
            alt: index === 0 ? `Photo principale de ${title}` : `Photo ${index + 1} de ${title}`,
            source: image.source,
            mirror: image.mirror,
            credit: photoCredit(image.url, sale),
          }))}
          initialIndex={galleryIndex}
          title={title}
          onClose={() => setGalleryIndex(null)}
        />
      ) : null}
    </div>
  );
}
