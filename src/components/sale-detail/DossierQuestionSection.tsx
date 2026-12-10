"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { askDossierQuestion, fetchDossierQuestionAvailability } from "@/lib/client-api/dossier";
import { documentPageHref } from "@/lib/document-reading";
import {
  DOSSIER_QUESTION_MAX_CHARS,
  normalizeDossierQuestion,
  type DossierAnswer,
  type DossierQuestionAvailability,
} from "@/lib/dossier-question";
import * as queryKeys from "@/lib/query-keys";
import type { SaleAccessMode } from "@/lib/query-keys";
import { DossierAiUnavailable } from "./DossierAiUnavailable";
import styles from "./DossierInsights.module.css";
import { UnlockCallToAction } from "./UnlockCallToAction";

/** Questions qu'un acheteur pose le plus souvent : un clic remplit la zone, rien n'est envoyé. */
export const DOSSIER_QUESTION_EXAMPLES = [
  "Le bien est-il occupé, et par qui ?",
  "Quelle surface les pièces indiquent-elles ?",
  "Y a-t-il des charges de copropriété impayées ?",
  "Quels travaux ou désordres sont signalés ?",
] as const;

const STATUS_NOTE: Record<DossierAnswer["status"], string | null> = {
  answered: null,
  unverified:
    "Aucun passage n’a pu être retrouvé mot pour mot dans les pièces pour appuyer cette réponse : vérifiez-la dans les pièces avant de vous y fier.",
  not_found: null,
};

type Exchange = { question: string; answer: DossierAnswer };

/**
 * « Interroger le dossier » : une question libre sur les pièces publiées avec la vente, une réponse
 * courte qui cite le passage et sa page. Offre Analyse, ou vente débloquée. Rien ne s'affiche quand
 * la vente n'a pas de pièce lisible ou que la lecture par IA n'est pas en service ; une erreur de
 * chargement laisse un message d'indisponibilité et « Réessayer ».
 */
export function DossierQuestionSection({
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
  const fieldId = useId();
  const [draft, setDraft] = useState("");
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const availability = useQuery<DossierQuestionAvailability>({
    queryKey: queryKeys.saleDossier("question", saleId, access, userKey),
    queryFn: () => fetchDossierQuestionAvailability(saleId),
    enabled,
    staleTime: 10 * 60_000,
    retry: false,
  });
  const ask = useMutation({
    mutationFn: (question: string) => askDossierQuestion(saleId, question),
    onSuccess: (answer, question) => {
      setExchanges((previous) => [{ question, answer }, ...previous].slice(0, 6));
      setDraft("");
    },
  });

  const data = availability.data;
  if (!enabled) return null;
  if (!data) {
    if (!availability.isError) return null;
    return (
      <section
        id="questions-dossier"
        className={styles.card}
        aria-labelledby="dossier-question-title"
      >
        <h3 id="dossier-question-title">Interroger le dossier</h3>
        <DossierAiUnavailable
          onRetry={() => void availability.refetch()}
          retrying={availability.isFetching}
        />
      </section>
    );
  }

  if (data.access === "teaser") {
    return (
      <section
        id="questions-dossier"
        className={styles.card}
        aria-labelledby="dossier-question-title"
      >
        <h3 id="dossier-question-title">Interroger le dossier</h3>
        <p className={styles.lead}>
          Posez votre question sur les pièces de cette vente (occupation, surface, charges, travaux)
          : la réponse cite le passage et sa page. Inclus dans l’offre Analyse ou en débloquant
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
  if (!data.available) return null;

  const question = normalizeDossierQuestion(draft);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (question && !ask.isPending) ask.mutate(question);
  }

  return (
    <section
      id="questions-dossier"
      className={styles.card}
      aria-labelledby="dossier-question-title"
    >
      <h3 id="dossier-question-title">Interroger le dossier</h3>
      <p className={styles.lead}>
        Posez une question sur les{" "}
        {data.documentCount > 1 ? `${data.documentCount} pièces` : "pièces"} publiées avec cette
        vente. La réponse vient des pièces seules et cite le passage et sa page.
      </p>
      <form className={styles.form} onSubmit={submit}>
        <label htmlFor={fieldId}>Votre question</label>
        <textarea
          id={fieldId}
          value={draft}
          maxLength={DOSSIER_QUESTION_MAX_CHARS}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Exemple : le locataire a-t-il un bail, et jusqu’à quand ?"
        />
        <div className={styles.formRow}>
          <button type="submit" className={styles.submit} disabled={!question || ask.isPending}>
            {ask.isPending ? "Lecture des pièces…" : "Poser la question"}
          </button>
          {ask.isPending ? (
            <span role="status" className={styles.asked}>
              La lecture prend jusqu’à une minute.
            </span>
          ) : null}
        </div>
      </form>
      {exchanges.length === 0 && !ask.isPending ? (
        <div className={styles.suggestions} role="group" aria-label="Exemples de questions">
          {DOSSIER_QUESTION_EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              className={styles.suggestion}
              onClick={() => setDraft(example)}
            >
              {example}
            </button>
          ))}
        </div>
      ) : null}
      {ask.isError ? (
        <p role="alert" className={styles.highlight}>
          {ask.error instanceof Error && ask.error.message
            ? ask.error.message
            : "La réponse n’a pas pu être préparée. Réessayez dans un instant."}
        </p>
      ) : null}
      <div aria-live="polite">
        {exchanges.map((exchange, index) => {
          const note = STATUS_NOTE[exchange.answer.status];
          return (
            <article
              key={`${exchanges.length - index}-${exchange.question}`}
              className={styles.answer}
            >
              <p className={styles.asked}>{exchange.question}</p>
              <p className={styles.answerText}>{exchange.answer.answer}</p>
              {note ? <p className={styles.highlight}>{note}</p> : null}
              {exchange.answer.citations.map((citation, citationIndex) => {
                const href = documentPageHref(citation.document.url, citation.page);
                const source = `${citation.document.label}, page ${citation.page}`;
                return (
                  <div key={citationIndex}>
                    <blockquote className={styles.quote}>« {citation.quote} »</blockquote>
                    <p className={styles.source}>
                      {href ? (
                        <a href={href} target="_blank" rel="noopener noreferrer">
                          {source}
                        </a>
                      ) : (
                        source
                      )}
                    </p>
                  </div>
                );
              })}
              {exchange.answer.partial ? (
                <p className={styles.note}>
                  Dossier volumineux : seules les pages les plus proches de votre question ont été
                  lues.
                </p>
              ) : null}
            </article>
          );
        })}
      </div>
      <p className={styles.note}>
        Réponse préparée par un modèle d’IA à partir des pièces, noms de personnes remplacés par
        leur rôle. Elle peut être incomplète ou inexacte : vérifiez le passage cité dans la pièce et
        faites confirmer par votre avocat. Votre question est transmise à ce modèle (Anthropic) et
        n’est pas conservée par Immojudis : n’y indiquez ni nom ni donnée personnelle. Information,
        pas un conseil juridique.
      </p>
    </section>
  );
}
