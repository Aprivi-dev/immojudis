"use client";

import { Fragment, useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { LoadErrorNotice } from "@/components/LoadErrorNotice";
import { LandParcelDiagram } from "@/components/sale-detail/LandParcelDiagram";
import { ParcelPhotos } from "@/components/sale-detail/ParcelPhotos";
import {
  SALE_DETAIL_COMMUNE_RISKS_HREF,
  SALE_DETAIL_LAND_HREF,
} from "@/components/sale-detail/sale-detail-anchors";
import { Notice } from "@/components/ui/primitives";
import { exampleLandSummary } from "@/lib/example-land-summary";
import { safeExternalHttpUrl } from "@/lib/external-url";
import { formatNumericDate } from "@/lib/format/dates";
import { fetchSaleLandDossier, fetchSaleLandSummary } from "@/lib/land-report-client";
import type { LandSummary, LandSummaryResponse } from "@/lib/land-report-summary";
import * as queryKeys from "@/lib/query-keys";
import type { AuctionSale } from "@/lib/types";
import { userMessage } from "@/lib/user-messages";
import landStyles from "./LandPotentialPanel.module.css";
import checkStyles from "./ListingPreparation.module.css";
import layoutStyles from "./SaleDetailLayout.module.css";

const LONG_WAIT_MS = 20_000;

/** Le résumé prêt, sinon celui du dossier calculé maintenant. */
async function readParcelSummary(
  saleId: string,
): Promise<Exclude<LandSummaryResponse, { status: "pending" }>> {
  const prepared = await fetchSaleLandSummary(saleId);
  if (prepared.status !== "pending") return prepared;
  return { status: "ready", summary: (await fetchSaleLandDossier(saleId)).summary };
}

export function ParcelSummary({
  saleId,
  access,
  userId,
  enabled,
  loadingHeight,
}: {
  saleId: string;
  access: queryKeys.SaleAccessMode;
  userId: string | undefined;
  enabled: boolean;
  /** Place gardée tant que rien n'est affiché, en pixels : la même qu'avant le montage. */
  loadingHeight: number;
}) {
  const { data, error, isPending, isFetching, refetch } = useQuery({
    queryKey: queryKeys.landSummary(saleId, access, userId),
    queryFn: () => readParcelSummary(saleId),
    enabled,
    staleTime: 10 * 60_000,
    retry: false,
  });
  const reading = data === undefined && isFetching;
  const waiting = reading || isPending;
  const longWait = useLongWait(reading);

  return (
    <div style={waiting ? { minHeight: loadingHeight } : undefined}>
      {/* Toujours montée : une région créée avec son texte n'est pas toujours annoncée. */}
      <p role="status" className={reading ? "mb-4 text-ink-soft" : "sr-only"}>
        {reading
          ? longWait
            ? "C’est plus long que prévu. Vous pouvez continuer votre lecture : le bloc se remplira."
            : "Recherche de la parcelle et lecture des cartes officielles…"
          : data?.status === "ready"
            ? "Le résumé de la parcelle est prêt."
            : ""}
      </p>
      {data?.status === "ready" ? (
        <ParcelSummaryContent summary={data.summary}>
          <ParcelPhotos saleId={saleId} userId={userId} summary={data.summary} />
        </ParcelSummaryContent>
      ) : data?.reason === "withheld" ? (
        <p>La parcelle n’est pas affichée pour cette vente.</p>
      ) : data ? (
        <>
          <p>Vente passée ou annulée&nbsp;: la parcelle n’a pas été recherchée.</p>
          <DossierLink />
        </>
      ) : waiting ? (
        <SummarySkeleton />
      ) : isQuotaReached(error) ? (
        <Notice tone="neutral" role="alert">
          {userMessage(error)}
        </Notice>
      ) : (
        <LoadErrorNotice
          title="Les cartes officielles n’ont pas pu être lues."
          detail="Rien n’est vérifié pour le moment."
          onRetry={() => void refetch()}
        />
      )}
    </div>
  );
}

/** Annonce exemple : une parcelle inventée, sans aucune requête. */
export function ExampleParcelSummary({
  sale,
}: {
  sale: Pick<AuctionSale, "property_type" | "land_surface_m2">;
}) {
  return <ParcelSummaryContent summary={exampleLandSummary(sale)} />;
}

/** Trop de dossiers lus : réessayer tout de suite n'y changerait rien. */
function isQuotaReached(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 429;
}

function useLongWait(waiting: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setLate(true), LONG_WAIT_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [waiting]);
  return late;
}

/** Une ligne ne commence ni par « : » ni par « % » : les phrases du résumé arrivent avec des espaces ordinaires. */
function unbroken(text: string | null): string | null {
  return text && text.replace(/ (?=[:;?!%€»]|m²)/g, "\u00a0").replaceAll("« ", "«\u00a0");
}

function ParcelSummaryContent({
  summary,
  children,
}: {
  summary: LandSummary;
  /** Sous le texte et le contour, avant les sources. */
  children?: ReactNode;
}) {
  const documentUrl = safeExternalHttpUrl(summary.proof.documentUrl);
  const diagram = summary.parcels.length ? (
    <LandParcelDiagram
      parcels={summary.parcels}
      zones={[]}
      compact
      dashed={summary.level === "probable"}
    />
  ) : null;
  return (
    <div
      className={diagram ? "grid gap-x-10 gap-y-6 @3xl:grid-cols-[minmax(0,1fr)_260px]" : undefined}
    >
      <div className="grid min-w-0 content-start gap-5">
        <div className="grid max-w-[78ch] gap-1.5">
          <p className="text-lg font-semibold">{unbroken(summary.identity)}</p>
          <p className="text-ink-soft">{unbroken(summary.proof.text)}</p>
          {documentUrl ? (
            <a
              href={documentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-action justify-self-start"
            >
              Ouvrir la pièce <span className="sr-only">(nouvel onglet)</span>
            </a>
          ) : null}
          {summary.notes.map((note) => (
            <p key={note}>{unbroken(note)}</p>
          ))}
          {summary.level === "unknown" ? (
            <a href={SALE_DETAIL_COMMUNE_RISKS_HREF} className="text-action justify-self-start">
              Voir les risques de la commune
            </a>
          ) : null}
        </div>

        {summary.building || summary.planning ? (
          <dl className={landStyles.summaryList}>
            {summary.building ? (
              <div className={landStyles.summaryRow}>
                <dt>Bâtiment</dt>
                <dd>
                  {unbroken(summary.building.text)}
                  {summary.building.notes.map((note) => (
                    <p key={note} className="mt-1 text-note font-normal text-ink-soft">
                      {unbroken(note)}
                    </p>
                  ))}
                </dd>
              </div>
            ) : null}
            {summary.planning ? (
              <div className={landStyles.summaryRow}>
                <dt>Urbanisme</dt>
                <dd>{unbroken(summary.planning)}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}

        {summary.points.length ? (
          <div>
            <h3 className="title-row mb-3">{unbroken(summary.pointsHeading)}</h3>
            <ul className={checkStyles.checkList}>
              {summary.points.map((point) => (
                <li key={point.key}>
                  <div>
                    <strong>{unbroken(point.title)}</strong>
                    <span className={checkStyles.todo}>
                      <span>À vérifier&nbsp;: </span>
                      {unbroken(point.check.charAt(0).toLowerCase() + point.check.slice(1))}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
            {summary.morePoints ? (
              <p className={checkStyles.checksNote}>
                {summary.morePoints > 1
                  ? `${summary.morePoints} autres constats dans le dossier complet.`
                  : "1 autre constat dans le dossier complet."}
              </p>
            ) : null}
          </div>
        ) : null}
        {summary.alreadyRaised ? <p>{unbroken(summary.alreadyRaised)}</p> : null}
        {summary.nothingFound ? (
          <div>
            <p className="font-semibold">{unbroken(summary.nothingFound.title)}</p>
            <p className={checkStyles.checksEmpty}>{unbroken(summary.nothingFound.text)}</p>
          </div>
        ) : null}
        {summary.unverified ? <p>{unbroken(summary.unverified)}</p> : null}
      </div>

      {diagram ? (
        <>
          <div className="hidden @3xl:block">{diagram}</div>
          <details className="border-b border-rule @3xl:hidden">
            <summary className="ruled-link">Voir le contour</summary>
            <div className="pb-5">{diagram}</div>
          </details>
        </>
      ) : null}

      {children}

      <div className="@3xl:col-span-full">
        <p className={layoutStyles.fineprint}>
          {summary.sources.length ? (
            <>
              Sources lues le {formatNumericDate(summary.readAt)}&nbsp;:{" "}
              {summary.sources.map(({ label, url }, index) => (
                <Fragment key={url}>
                  {index ? ", " : null}
                  <a href={url} target="_blank" rel="noopener noreferrer" className="underline">
                    {label}
                    <span className="sr-only"> (nouvel onglet)</span>
                  </a>
                </Fragment>
              ))}
              .{" "}
            </>
          ) : null}
          Lecture automatique, sans valeur juridique.
        </p>
        <DossierLink />
      </div>
    </div>
  );
}

function DossierLink() {
  return (
    <a href={SALE_DETAIL_LAND_HREF} className="text-action">
      Ouvrir le dossier complet
    </a>
  );
}

/** Les lignes à venir : identité, urbanisme et deux points. */
function SummarySkeleton() {
  return (
    <div aria-hidden="true" className="grid gap-6">
      {["w-2/3", "w-full", "w-5/6", "w-5/6"].map((width, index) => (
        <div key={index} className={`${landStyles.skeleton} ${width} justify-self-start`} />
      ))}
    </div>
  );
}
