"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchListingGaps } from "@/lib/client-api/dossier";
import { documentPageHref } from "@/lib/document-reading";
import type { ListingGapsResponse } from "@/lib/listing-gaps";
import * as queryKeys from "@/lib/query-keys";
import type { SaleAccessMode } from "@/lib/query-keys";
import { DossierAiUnavailable } from "./DossierAiUnavailable";
import styles from "./DossierInsights.module.css";
import { UnlockCallToAction } from "./UnlockCallToAction";

const KIND_LABEL = { contradiction: "L’annonce dit autre chose", omission: "Absent de l’annonce" };

/**
 * « Ce que l'annonce ne dit pas » : les écarts entre l'annonce et les pièces officielles, chacun avec
 * la phrase de l'annonce (pour une contradiction) et le passage de la pièce, lié à sa page. Offre
 * Analyse, ou vente débloquée. Rien ne s'affiche quand la vente n'a pas de pièce lue ; une erreur
 * laisse un message d'indisponibilité et « Réessayer ».
 */
export function ListingGapsSection({
  saleId,
  enabled,
  access = "discovery",
  userKey = null,
}: {
  saleId: string;
  enabled: boolean;
  access?: SaleAccessMode;
  userKey?: string | null;
}) {
  const query = useQuery<ListingGapsResponse>({
    queryKey: queryKeys.saleDossier("gaps", saleId, access, userKey),
    queryFn: () => fetchListingGaps(saleId),
    enabled,
    staleTime: 30 * 60_000,
    retry: false,
  });
  if (!enabled) return null;
  if (!query.data) {
    return (
      <section
        id="ecarts-annonce"
        className={`${styles.card} ${styles.placeholder}`}
        aria-labelledby="listing-gaps-title"
        aria-busy={!query.isError}
      >
        <h3 id="listing-gaps-title">Ce que l’annonce ne dit pas</h3>
        {query.isError ? (
          <DossierAiUnavailable onRetry={() => void query.refetch()} retrying={query.isFetching} />
        ) : (
          <p role="status" className={styles.lead}>
            Comparaison de l’annonce et des pièces… La première lecture prend jusqu’à une minute.
          </p>
        )}
      </section>
    );
  }
  const data = query.data;
  if (data.access === "teaser") {
    return (
      <section id="ecarts-annonce" className={styles.card} aria-labelledby="listing-gaps-title">
        <h3 id="listing-gaps-title">Ce que l’annonce ne dit pas</h3>
        <p className={styles.lead}>
          L’annonce est comparée aux pièces officielles du dossier : surface annoncée et surface
          mesurée, bien annoncé libre et bail cité, fait important que l’annonce passe sous silence.
          Chaque écart renvoie à la page de la pièce. Inclus dans l’offre Analyse ou en débloquant
          cette vente.
        </p>
        <UnlockCallToAction
          primaryClassName={styles.cta}
          secondaryClassName={`${styles.cta} ${styles.ctaSecondary}`}
          messageClassName={styles.lead}
        />
      </section>
    );
  }
  if (data.status !== "ready") return null;

  const contradictions = data.gaps.filter((gap) => gap.kind === "contradiction").length;
  return (
    <section id="ecarts-annonce" className={styles.card} aria-labelledby="listing-gaps-title">
      <h3 id="listing-gaps-title">Ce que l’annonce ne dit pas</h3>
      {data.gaps.length ? (
        <p className={styles.lead}>
          {data.gaps.length > 1
            ? `${data.gaps.length} écarts relevés entre l’annonce et les pièces`
            : "1 écart relevé entre l’annonce et les pièces"}
          {contradictions
            ? `, dont ${contradictions} où l’annonce dit autre chose que les pièces`
            : ""}
          . Les pièces font foi : vérifiez chaque passage et faites-le confirmer par votre avocat.
        </p>
      ) : (
        <p className={styles.lead}>
          Aucun écart relevé entre l’annonce et les points lus dans les pièces. Cela ne remplace pas
          la lecture des pièces en entier avec votre avocat.
        </p>
      )}
      {data.gaps.map((gap, index) => {
        const href = documentPageHref(gap.document?.url ?? null, gap.page);
        const source = `${gap.document?.label ?? "Pièce du dossier"}, page ${gap.page}`;
        return (
          <article key={index} className={styles.item}>
            <div className={styles.itemHeader}>
              <p className={styles.itemTitle}>{gap.title}</p>
              <span
                className={`${styles.badge} ${gap.kind === "contradiction" ? styles.strong : styles.medium}`}
              >
                {KIND_LABEL[gap.kind]}
              </span>
            </div>
            <p className={styles.itemDetail}>{gap.explanation}</p>
            {gap.listingQuote ? (
              <p className={styles.source}>L’annonce : « {gap.listingQuote} »</p>
            ) : null}
            <blockquote className={styles.quote}>« {gap.quote} »</blockquote>
            <p className={styles.source}>
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {source}
                </a>
              ) : (
                source
              )}
            </p>
          </article>
        );
      })}
      <p className={styles.note}>
        Comparaison faite par un modèle d’IA entre le texte de l’annonce et les points relevés dans
        les pièces (noms de personnes remplacés par leur rôle). Elle peut manquer un écart ou en
        signaler un à tort. Information, pas un conseil juridique.
      </p>
    </section>
  );
}
