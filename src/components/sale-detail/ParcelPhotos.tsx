"use client";

import { useEffect, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { outlinePath } from "@/components/sale-detail/LandParcelDiagram";
import { WhenNear } from "@/components/sale-detail/SaleDetailLayout";
import {
  LAND_PHOTO_PERIODS,
  LAND_PHOTO_SIZE,
  isSamePhotoFrame,
  landPhotoFrame,
  type LandPhotoFrame,
  type LandPhotoPeriod,
} from "@/lib/land-photo";
import { fetchSaleLandPhoto } from "@/lib/land-report-client";
import type { LandSummary } from "@/lib/land-report-summary";
import * as queryKeys from "@/lib/query-keys";
import landStyles from "./LandPotentialPanel.module.css";

const PERIODS: Record<LandPhotoPeriod, { caption: string; alt: string }> = {
  "1950": { caption: "1950-1965", alt: "Photo aérienne prise entre 1950 et 1965" },
  "2000": { caption: "2000-2005", alt: "Photo aérienne prise entre 2000 et 2005" },
  recent: { caption: "Photo récente", alt: "Photo aérienne récente" },
};

/** L'année exacte quand elle est connue, sinon la période de la couverture. */
function photoText(period: LandPhotoPeriod, year: number | null | undefined) {
  return year ? { caption: `Vue de ${year}`, alt: `Photo aérienne de ${year}` } : PERIODS[period];
}

type PhotoSummary = Pick<LandSummary, "level" | "parcels">;

/** La parcelle vue du ciel à trois époques ; rien si elle n'est pas retenue, ou trop grande pour le cadre. */
export function ParcelPhotos({
  saleId,
  userId,
  summary,
}: {
  saleId: string;
  userId: string | undefined;
  summary: PhotoSummary;
}) {
  const frame =
    summary.level === "confirmed" || summary.level === "probable"
      ? landPhotoFrame(summary.parcels.map(({ geometry }) => geometry))
      : null;
  return frame ? (
    <div className="min-w-0 empty:hidden @3xl:col-span-full">
      <WhenNear placeholder="Photos aériennes…">
        <PhotoRow saleId={saleId} userId={userId} summary={summary} frame={frame} />
      </WhenNear>
    </div>
  ) : null;
}

function PhotoRow({
  saleId,
  userId,
  summary,
  frame,
}: {
  saleId: string;
  userId: string | undefined;
  summary: PhotoSummary;
  frame: LandPhotoFrame;
}) {
  const photos = useQueries({
    queries: LAND_PHOTO_PERIODS.map((period) => ({
      queryKey: queryKeys.landPhoto(saleId, userId, period, frame.bbox),
      queryFn: () => fetchSaleLandPhoto(saleId, period),
      staleTime: Infinity,
      retry: false,
    })),
  });
  const isOutdated = photos.some(({ data }) => data && !isSamePhotoFrame(data.bbox, frame.bbox));
  const queryClient = useQueryClient();
  // La parcelle a été corrigée depuis l'ouverture de la page : le nouveau résumé apporte un contour et des photos neufs.
  useEffect(() => {
    if (!isOutdated) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.landSummaryForSale(saleId) });
  }, [isOutdated, queryClient, saleId]);
  const failed = photos.filter(({ isError }) => isError);
  const shown = LAND_PHOTO_PERIODS.flatMap((period, index) => {
    const { data, isPending } = photos[index]!;
    if (data && !isSamePhotoFrame(data.bbox, frame.bbox)) return [];
    return data || isPending ? [{ period, photo: data, ...photoText(period, data?.year) }] : [];
  });
  const probable = summary.level === "probable";
  const outline = summary.parcels
    .map(({ geometry }) => outlinePath(geometry, frame.toImage))
    .join(" ");
  const outlineText = `avec le contour ${probable ? "probable " : ""}${summary.parcels.length > 1 ? "des parcelles" : "de la parcelle"}`;

  return (
    <>
      {shown.length ? (
        <>
          <div
            role="region"
            aria-label="Photos aériennes de la parcelle"
            tabIndex={0}
            className="flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain pb-2 @3xl:grid @3xl:grid-cols-3"
          >
            {shown.map(({ period, photo, caption, alt }) => (
              <figure key={period} className="w-4/5 shrink-0 snap-start @3xl:w-auto">
                <div className="relative aspect-4/3 overflow-hidden">
                  {photo ? (
                    <>
                      <PhotoImage blob={photo.blob} alt={`${alt}, ${outlineText}`} />
                      <PhotoOutline path={outline} dashed={probable} />
                    </>
                  ) : (
                    <div className={landStyles.skeleton} style={{ height: "100%" }} />
                  )}
                </div>
                <figcaption className="mt-2 text-note">{caption}</figcaption>
              </figure>
            ))}
          </div>
          <p className="mt-1 text-caption text-ink-soft">
            Photos aériennes&nbsp;: IGN, Licence Ouverte 2.0. Contour indicatif du cadastre (DGFiP,
            IGN)&nbsp;: il ne vaut pas bornage.
          </p>
        </>
      ) : null}
      {failed.length ? (
        <p role="alert" className="mt-2 flex flex-wrap items-center gap-x-4">
          Des photos aériennes n’ont pas pu être chargées.
          <button
            type="button"
            className="text-action"
            onClick={() => failed.forEach(({ refetch }) => void refetch())}
          >
            Réessayer
          </button>
        </p>
      ) : null}
    </>
  );
}

function PhotoImage({ blob, alt }: { blob: Blob; alt: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [blob]);
  return <img src={url} alt={alt} {...LAND_PHOTO_SIZE} className="size-full object-cover" />;
}

/** Trait ivoire bordé de noir : il se détache d'un toit clair comme d'un bois sombre. */
function PhotoOutline({ path, dashed }: { path: string; dashed: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${LAND_PHOTO_SIZE.width} ${LAND_PHOTO_SIZE.height}`}
      className="absolute inset-0 size-full"
      fill="none"
      strokeLinejoin="round"
      strokeDasharray={dashed ? "9 6" : undefined}
    >
      <path d={path} stroke="#000" strokeWidth={5} vectorEffect="non-scaling-stroke" />
      <path d={path} stroke="#fff8e1" strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
