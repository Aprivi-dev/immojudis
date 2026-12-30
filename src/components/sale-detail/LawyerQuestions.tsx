"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { printList, printListStyle, releasePrintList } from "@/components/sale-detail/print-list";
import { Fold } from "@/components/sale-detail/SaleDetailLayout";
import { keepAnchorAfterLateContent } from "@/components/sale-detail/sale-detail-anchors";
import { Button } from "@/components/ui/primitives";
import { apiRequest } from "@/lib/client-api-core";
import { lawyerQuestionsText, type LawyerQuestionsResponse } from "@/lib/lawyer-questions-text";
import * as queryKeys from "@/lib/query-keys";
import type { SaleAccessMode } from "@/lib/query-keys";

const HEADING = "Mes questions pour l’avocat";

const LIST_ID = "questions-avocat";

function fetchLawyerQuestions(saleId: string): Promise<LawyerQuestionsResponse> {
  return apiRequest(`/api/sales/${encodeURIComponent(saleId)}/lawyer-questions`, {
    timeoutMs: 15_000,
  });
}

/**
 * « Mes questions pour l'avocat » (n° 92) : les points que la fiche laisse ouverts, formulés comme
 * des questions à poser à son avocat avant d'enchérir. Le repérage est fait par le serveur
 * (`/api/sales/[id]/lawyer-questions`, qui reprend les questions de l'agent d'information) : ce
 * composant ne fait que l'afficher. Copiable et imprimable ; aucun envoi, rien n'est enregistré.
 * Rien n'est affiché quand la lecture est refusée ou échoue. Le repérage porte sur la ligne brute,
 * sans le filtrage de la relecture IA que la fiche applique : une liste vide ne dit donc pas que la
 * fiche est complète, et le message ne le laisse pas entendre.
 */
export function LawyerQuestions({
  saleId,
  access,
  userKey,
}: {
  saleId: string;
  access: SaleAccessMode;
  userKey: string;
}) {
  const query = useQuery({
    queryKey: queryKeys.lawyerQuestions(saleId, access, userKey),
    queryFn: () => fetchLawyerQuestions(saleId),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const [status, setStatus] = useState("");
  // La liste démontée ne laisse pas sa désignation d'impression sur la page.
  useEffect(() => () => releasePrintList(LIST_ID), []);
  const questions = query.data?.questions;
  if (!questions) return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(lawyerQuestionsText(questions ?? [], HEADING));
      setStatus("Liste copiée.");
    } catch {
      setStatus("Copie impossible : sélectionnez le texte de la liste.");
    }
  }

  return (
    // La liste arrive après la navigation, au-dessus des conditions de la vente (`#participation`).
    <div ref={keepAnchorAfterLateContent}>
      <Fold
        id={LIST_ID}
        title={HEADING}
        summary={
          questions.length
            ? `${questions.length} question${questions.length > 1 ? "s" : ""} à poser avant d’enchérir`
            : "Aucune question détectée automatiquement"
        }
      >
        <style>{printListStyle(LIST_ID)}</style>
        <div>
          <p className="max-w-[78ch] leading-relaxed text-ink-soft">
            Les points que la fiche laisse ouverts, à poser à votre avocat avant d’enchérir. Rien
            n’est envoyé : la liste reste sur cet écran.
          </p>
          {questions.length ? (
            <>
              <ol className="mt-3 list-decimal space-y-3 pl-5 leading-relaxed">
                {questions.map((entry) => (
                  <li key={entry.key}>
                    <span className="font-semibold">{entry.label} : </span>
                    {entry.question}
                    <span className="block text-note text-ink-soft">
                      Dans la fiche : {entry.reason}
                    </span>
                  </li>
                ))}
              </ol>
              <div className="mt-3 flex flex-wrap items-center gap-2 print:hidden">
                <Button variant="secondary" size="sm" onClick={() => void copy()}>
                  Copier la liste
                </Button>
                <Button variant="secondary" size="sm" onClick={() => printList(LIST_ID)}>
                  Imprimer
                </Button>
                <span role="status" className="text-note font-semibold text-ink-soft">
                  {status}
                </span>
              </div>
            </>
          ) : (
            <p className="mt-3 leading-relaxed">
              Aucune question détectée automatiquement. Relisez tout de même le cahier des
              conditions de vente avec votre avocat.
            </p>
          )}
        </div>
      </Fold>
    </div>
  );
}
