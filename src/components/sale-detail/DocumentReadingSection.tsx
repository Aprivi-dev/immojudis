"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchDocumentReading } from "@/lib/client-api";
import { OPEN_STATE_LABELS, openFindings, proofSource } from "@/lib/document-findings";
import { counted } from "@/lib/format/counted";
import * as queryKeys from "@/lib/query-keys";
import type { SaleAccessMode } from "@/lib/query-keys";
import {
  DOCUMENT_READING_IMPORTANCE,
  DOCUMENT_READING_THEMES,
  documentPageHref,
  groupReadingPoints,
  readingHighlights,
  shownReadingPoints,
  type DocumentReadingResponse,
  unreadablePiecesSentence,
} from "@/lib/document-reading";
import { DocumentFindings } from "./DocumentFindings";
import styles from "./DossierBlocks.module.css";
import { ClosedForSale } from "./UnlockCallToAction";

export type ReadingQueryArgs = {
  saleId: string;
  enabled: boolean;
  access: SaleAccessMode;
  userKey: string | null;
};

/** L'importance d'un point relevé, en couleur (son nom est écrit) ; « info » reste neutre. */
const IMPORTANCE_TONES = { alerte: styles.strong, attention: styles.medium, info: "" };

/**
 * Une seule lecture par vente et par compte, partagée par l'encart de tête, le bloc des travaux et la
 * section des pièces.
 */
export function useDocumentReading({ saleId, enabled, access, userKey }: ReadingQueryArgs) {
  return useQuery<DocumentReadingResponse>({
    queryKey: queryKeys.documentReading(saleId, access, userKey),
    queryFn: () => fetchDocumentReading(saleId),
    enabled,
    staleTime: 10 * 60_000,
    retry: false,
  });
}

/**
 * « Ce que disent les pièces », sous la description de la fiche : trois lignes au plus, d'abord ce qu'elles
 * signalent, puis les points les plus importants des sujets non jugés, chacun renvoyant à sa citation dans la
 * section 05. Pour un compte gratuit qui n'a pas débloqué la vente, le bloc dit seulement qu'il est fermé, sans
 * nombre, comme dans la section. Rien tant que la lecture n'a pas de point à montrer.
 */
export function DocumentReadingHighlights({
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
  const { data } = useDocumentReading({ saleId, enabled, access, userKey });
  if (!enabled || !data) return null;
  if (data.access === "teaser") {
    if (!data.pointCount) return null;
    return (
      <aside className={styles.block} aria-labelledby="reading-highlights-title">
        <h4 id="reading-highlights-title">Ce que disent les pièces</h4>
        <p className={styles.lead}>
          <ClosedForSale describedBy="reading-highlights-title" />
        </p>
      </aside>
    );
  }
  const points = data.status === "completed" ? shownReadingPoints(data.points) : [];
  const findings = openFindings(data.findings ?? []);
  const reported = findings.filter(({ state }) => state === "present");
  const rows = [
    ...reported.map(({ title, proofs: [proof] }) => ({
      badge: OPEN_STATE_LABELS.present,
      tone: "",
      title,
      source: proofSource(proof),
    })),
    ...readingHighlights(points.filter(({ judged }) => !judged)).map((point) => ({
      badge: DOCUMENT_READING_IMPORTANCE[point.importance],
      tone: IMPORTANCE_TONES[point.importance],
      title: point.title,
      source: `${point.document?.label ?? "Pièce du dossier"}, page ${point.page}`,
    })),
  ].slice(0, 3);
  if (!rows.length) return null;
  const total = findings.length + points.length;
  const fromListingOnly =
    !points.length && reported.every(({ proofs }) => proofs.every(({ page }) => page === null));
  return (
    <aside className={styles.block} aria-labelledby="reading-highlights-title">
      <h4 id="reading-highlights-title">
        {!findings.length
          ? "Ce que disent les pièces"
          : fromListingOnly
            ? "Ce que dit l’annonce"
            : "Ce que disent l’annonce et les pièces"}
      </h4>
      <ul>
        {rows.map(({ badge, tone, title, source }, index) => (
          <li key={index} className={`${styles.item} ${styles.itemHeader}`}>
            <span className={`${styles.badge} ${tone}`}>{badge}</span>
            <span className={styles.itemTitle}>{title}</span>
            <span className={styles.source}>{source}</span>
          </li>
        ))}
      </ul>
      <a href="#pieces" className={styles.stateAction}>
        {total > 3
          ? `Voir les ${total} points et leurs citations`
          : findings.length
            ? "Voir les citations"
            : "Voir les citations dans les pièces"}
      </a>
    </aside>
  );
}

/**
 * « Lecture des pièces »: what the case documents say about occupation, works,
 * diagnostics, co-ownership… Every point quotes the document and links to the
 * cited page. A free account only reads that the block is closed (no count), until the sale is
 * opened. Without any published document there is nothing to read nor to wait for: the list of
 * documents, just above, already says so.
 */
export function DocumentReadingSection({
  saleId,
  enabled,
  access = "discovery",
  userKey = null,
  noPieces = false,
}: {
  saleId: string;
  enabled: boolean;
  /** The view the account reads: its key keeps the free teaser out of an unlocked sale's cache. */
  access?: SaleAccessMode;
  /** The signed-in account, so that a cached reading never crosses accounts. */
  userKey?: string | null;
  /** The sale has no published document. */
  noPieces?: boolean;
}) {
  const query = useDocumentReading({ saleId, enabled, access, userKey });
  if (!enabled) return null;
  const findings = (query.data?.access === "full" && query.data.findings) || [];
  if (
    noPieces &&
    !findings.length &&
    !(query.data?.access === "full" && query.data.status === "completed")
  )
    return null;
  // Trois états visibles avant la lecture, à hauteur réservée : chargement, erreur (avec
  // « Réessayer ») et pièces non lisibles. Aucun ne dépend de ce que le compte a le droit de lire :
  // le cas « teaser » plus bas reste inchangé.
  if (!query.data) {
    return (
      <section
        id="lecture-pieces"
        className={`${styles.block} ${styles.placeholder}`}
        aria-labelledby="document-reading-title"
        aria-busy={!query.isError}
      >
        <h3 id="document-reading-title">Lecture des pièces du dossier</h3>
        {query.isError ? (
          <>
            <p role="alert" className={styles.lead}>
              La lecture des pièces n’a pas pu être chargée.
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
            Lecture des pièces en cours…
          </p>
        )}
      </section>
    );
  }
  const data = query.data;

  if (data.access === "teaser") {
    if (!data.pointCount) return null;
    return (
      <section
        id="lecture-pieces"
        className={styles.block}
        aria-labelledby="document-reading-title"
      >
        <h3 id="document-reading-title">Lecture des pièces du dossier</h3>
        <p className={styles.lead}>
          <ClosedForSale describedBy="document-reading-title" />
        </p>
      </section>
    );
  }

  // Des constats se montrent même quand la lecture des pièces par thème n'a pas abouti ou n'existe pas.
  const unreadable = findings.length ? null : unreadablePiecesSentence(data.status);
  if (unreadable) {
    return (
      <section
        id="lecture-pieces"
        className={`${styles.block} ${styles.placeholder}`}
        aria-labelledby="document-reading-title"
      >
        <h3 id="document-reading-title">Lecture des pièces du dossier</h3>
        <p className={styles.lead}>{unreadable} Lisez-les directement :</p>
        <a href="#documents" className={styles.stateAction}>
          Voir les pièces disponibles
        </a>
      </section>
    );
  }
  if (data.status !== "completed" && !findings.length) {
    return (
      <section
        id="lecture-pieces"
        className={styles.block}
        aria-labelledby="document-reading-title"
      >
        <h3 id="document-reading-title">Lecture des pièces du dossier</h3>
        <p className={styles.lead}>
          La lecture des pièces de cette vente est en préparation. Elle apparaîtra ici dès que les
          documents auront été lus.
        </p>
      </section>
    );
  }

  const points = shownReadingPoints(data.points);
  const groups = groupReadingPoints(points);
  const listingOnly = noPieces && findings.length > 0 && !points.length;
  return (
    <section id="lecture-pieces" className={styles.block} aria-labelledby="document-reading-title">
      <h3 id="document-reading-title">
        {listingOnly ? "Lecture de l’annonce" : "Lecture des pièces du dossier"}
      </h3>
      {findings.length ? <DocumentFindings findings={findings} listingOnly={listingOnly} /> : null}
      {findings.length && !points.length ? null : (
        <p className={styles.lead}>
          {points.length
            ? `${findings.length ? "Lecture par thème : " : ""}${counted(points.length, "point")} relevé${points.length > 1 ? "s" : ""} dans les pièces. Chaque point cite le passage de la pièce (noms de personnes remplacés par leur rôle) : vérifiez-le dans la pièce et faites-le confirmer par votre avocat.`
            : "Aucun point particulier relevé dans les pièces lues. Lisez-les quand même en entier avec votre avocat."}
        </p>
      )}
      {groups.map((group) => (
        <div key={group.theme}>
          <h4>{DOCUMENT_READING_THEMES[group.theme]}</h4>
          {group.points.map((point, index) => {
            const href = documentPageHref(point.document?.url ?? null, point.page);
            const source = `${point.document?.label ?? "Pièce du dossier"}, page ${point.page}`;
            return (
              <article key={`${group.theme}-${index}`} className={styles.item}>
                <div className={styles.itemHeader}>
                  <p className={styles.itemTitle}>{point.title}</p>
                  <span className={`${styles.badge} ${IMPORTANCE_TONES[point.importance]}`}>
                    {DOCUMENT_READING_IMPORTANCE[point.importance]}
                  </span>
                </div>
                {point.explanation ? (
                  <p className={styles.itemDetail}>{point.explanation}</p>
                ) : null}
                <blockquote className={styles.quote}>« {point.quote} »</blockquote>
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
        </div>
      ))}
      {findings.length && !points.length ? null : (
        <p className={styles.note}>
          Lecture faite par un modèle d’IA à partir des pièces publiées
          {data.partial ? " (pour les dossiers volumineux, les pages les plus utiles)" : ""}. Seuls
          les points dont la citation a été retrouvée mot pour mot dans la pièce sont affichés ; les
          noms de personnes y sont remplacés par leur rôle. Cette lecture ne remplace ni la lecture
          complète du dossier ni le conseil de votre avocat.
        </p>
      )}
    </section>
  );
}
