"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchSalePassages } from "@/lib/client-api";
import * as queryKeys from "@/lib/query-keys";
import type { SaleAccessMode } from "@/lib/query-keys";
import {
  describePreviousPassage,
  describeTimelineEvent,
  formatPassageDate,
  type SalePassagesResponse,
  type SalePassagesSummary,
  type SalePassagesTeaserSummary,
} from "@/lib/sale-passages";
import styles from "./SalePassagesSection.module.css";
import { ClosedForSale } from "./UnlockCallToAction";

function summaryLine(summary: SalePassagesSummary): string | null {
  const parts = [
    summary.previousPassageCount > 0
      ? summary.previousPassageCount > 1
        ? `Ce bien est déjà passé ${summary.previousPassageCount} fois aux enchères.`
        : "Ce bien est déjà passé aux enchères."
      : null,
    summary.postponementCount > 0
      ? summary.postponementCount > 1
        ? `La vente a été reportée ${summary.postponementCount} fois.`
        : "La vente a déjà été reportée."
      : null,
    summary.priceChangePct != null && summary.priceChangePct !== 0
      ? summary.priceChangePct < 0
        ? `La mise à prix a baissé de ${-summary.priceChangePct} %.`
        : `La mise à prix a augmenté de ${summary.priceChangePct} %.`
      : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : null;
}

/**
 * L'historique d'une vente qu'un compte gratuit n'a pas débloquée a-t-il quelque chose à dire (un
 * passage précédent, un report, une mise à prix baissée) ? Le bloc fermé ne s'affiche qu'alors, sans
 * nombre ni fait.
 */
function teaserHasHistory(summary: SalePassagesTeaserSummary): boolean {
  return summary.previousPassageCount > 0 || summary.postponementCount > 0 || summary.priceDropped;
}

/**
 * « Historique de la vente »: earlier passages of the property and what changed
 * on this listing. Analyse sees the details; a free account sees whether there
 * is a history at all, never the dates or prices.
 */
export function SalePassagesSection({
  saleId,
  startingPrice,
  enabled,
  access = "discovery",
  userKey = null,
}: {
  saleId: string;
  startingPrice: number | null;
  enabled: boolean;
  /** The view the account reads: its key keeps the free teaser out of an unlocked sale's cache. */
  access?: SaleAccessMode;
  /** The signed-in account, so that a cached reading never crosses accounts. */
  userKey?: string | null;
}) {
  const query = useQuery<SalePassagesResponse>({
    queryKey: queryKeys.salePassages(saleId, access, userKey),
    queryFn: () => fetchSalePassages(saleId),
    enabled,
    staleTime: 10 * 60_000,
    retry: false,
  });
  if (!enabled) return null;
  // Chargement et erreur (avec « Réessayer ») visibles, à hauteur réservée ; le cas « teaser »
  // plus bas reste inchangé : rien de plus n'est dit à un compte qui n'a pas le détail.
  if (!query.data) {
    return (
      <section
        id="historique"
        className={`${styles.card} ${styles.placeholder}`}
        aria-labelledby="sale-passages-title"
        aria-busy={!query.isError}
      >
        <h3 id="sale-passages-title">Historique de la vente</h3>
        {query.isError ? (
          <>
            <p role="alert" className={styles.lead}>
              L’historique de la vente n’a pas pu être chargé.
            </p>
            <button
              type="button"
              className={styles.stateAction}
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              Réessayer
            </button>
          </>
        ) : (
          <p role="status" className={styles.lead}>
            Chargement de l’historique…
          </p>
        )}
      </section>
    );
  }
  const data = query.data;

  if (data.access === "teaser") {
    if (!teaserHasHistory(data.summary)) return null;
    return (
      <section id="historique" className={styles.card} aria-labelledby="sale-passages-title">
        <h3 id="sale-passages-title">Historique de la vente</h3>
        <p className={styles.lead}>
          <ClosedForSale describedBy="sale-passages-title" />
        </p>
      </section>
    );
  }

  const highlight = summaryLine(data.summary);

  const events = data.timeline.filter((event) => event.kind !== "first_seen");
  const firstSeen = data.timeline.find((event) => event.kind === "first_seen");
  return (
    <section id="historique" className={styles.card} aria-labelledby="sale-passages-title">
      <h3 id="sale-passages-title">Historique de la vente</h3>
      {highlight ? (
        <p className={styles.highlight}>{highlight}</p>
      ) : (
        <p className={styles.lead}>
          Aucun passage précédent ni changement repéré pour cette vente
          {firstSeen ? ` depuis le ${formatPassageDate(firstSeen.observedAt)}` : ""}.
        </p>
      )}
      {data.previousPassages.length || events.length ? (
        <ol className={styles.list}>
          {[...events].reverse().map((event, index) => {
            const text = describeTimelineEvent(event);
            return (
              <li key={`event-${index}`} className={styles.item}>
                <p className={styles.itemTitle}>{text.title}</p>
                {text.detail ? <p className={styles.itemDetail}>{text.detail}</p> : null}
                <p className={styles.itemDate}>
                  Constaté le {formatPassageDate(event.observedAt)}
                  {event.backfilled ? " · valeur précédente reconstituée" : ""}
                </p>
              </li>
            );
          })}
          {data.previousPassages.map((passage) => {
            const text = describePreviousPassage(passage, startingPrice);
            return (
              <li key={passage.saleDate} className={`${styles.item} ${styles.itemPassage}`}>
                <p className={styles.itemTitle}>{text.title}</p>
                {text.detail ? <p className={styles.itemDetail}>{text.detail}</p> : null}
                <p className={styles.itemDate}>Issue de cette audience non publiée</p>
              </li>
            );
          })}
        </ol>
      ) : null}
      <p className={styles.note}>
        Un passage précédent est retenu quand une annonce plus ancienne décrit le même bien : même
        numéro et même rue, même commune, même type et surface à 2 % près. Un bien remis en vente
        après une audience sans enchère, une surenchère ou une baisse de mise à prix apparaît ici.
      </p>
    </section>
  );
}
