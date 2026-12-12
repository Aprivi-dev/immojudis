"use client";

import { useState, type ComponentProps } from "react";
import type { FavoriteDossier } from "@/lib/favorite-dossier-shared";
import { trackProductEvent } from "@/lib/product-events";
import { visitChecksSavedMessage, type VisitChecksSaved } from "@/lib/visit-checklist";
import type { VisitCheckKey, VisitCheckValue, VisitChecks } from "@/lib/visit-checks";
import { useSaleDossier } from "./use-sale-dossier";
import { VisitChecklist, type VisitChecklistAnswers } from "./VisitChecklist";

/**
 * Ce que le compte voit de ses réponses, d'après « Mon dossier » et son droit
 * (`workspace.visitChecks` : offre Analyse, ou vente débloquée). Les réponses ne s'enregistrent que
 * sur une vente suivie ; sans le droit, celles déjà enregistrées restent lisibles et effaçables.
 * `null` : dossier pas encore lu.
 */
function answersMode(
  dossier: FavoriteDossier | null,
  entitled: boolean,
): { mode: VisitChecklistAnswers["mode"]; checks: VisitChecks } | null {
  if (!dossier) return null;
  const checks = dossier.visitChecks ?? {};
  if (!dossier.followed) return { mode: entitled ? "follow" : "invite", checks };
  if (entitled) return { mode: "edit", checks };
  return { mode: Object.keys(checks).length ? "readOnly" : "invite", checks };
}

/**
 * « Ma liste pour la visite » pour un compte connecté : ses réponses « Vu » / « Pas pu voir » aux
 * lignes qui portent une clé, enregistrées sur le favori (même requête que « Mon dossier »,
 * `useSaleDossier`). Une réponse se lit dès le clic ; un échec la remet à l'état d'avant et le dit.
 */
export function VisitChecklistForAccount({
  saleId,
  entitled,
  ...props
}: {
  saleId: string;
  /** Le compte a le droit d'enregistrer des réponses sur cette vente (offre Analyse, vente débloquée). */
  entitled: boolean;
} & Omit<ComponentProps<typeof VisitChecklist>, "account">) {
  const { dossier, save } = useSaleDossier(saleId);
  const [saved, setSaved] = useState<VisitChecksSaved | null>(null);
  const state = answersMode(dossier, entitled);

  // Chaque clic envoie toutes les réponses, à partir de celles déjà posées : les enregistrements du
  // dossier passent l'un après l'autre, le dernier fait foi. TanStack Query ne rappelle `onSuccess`
  // que pour la dernière demande.
  const saveAnswers = (next: VisitChecks, outcome: VisitChecksSaved) => {
    setSaved(null);
    save.mutate({ visitChecks: next }, { onSuccess: () => setSaved(outcome) });
  };

  let answers: VisitChecklistAnswers | null = null;
  if (state?.mode === "edit") {
    const { checks } = state;
    answers = {
      mode: "edit",
      checks,
      busy: save.isPending,
      onAnswer: (key: VisitCheckKey, answer: VisitCheckValue) => {
        const next = { ...checks };
        if (checks[key] === answer) {
          delete next[key];
          saveAnswers(next, "removed");
        } else {
          next[key] = answer;
          trackProductEvent("visit_check_answered");
          saveAnswers(next, answer);
        }
      },
    };
  } else if (state?.mode === "readOnly") {
    answers = {
      mode: "readOnly",
      checks: state.checks,
      busy: save.isPending,
      onErase: () => saveAnswers({}, "erased"),
    };
  } else if (state) {
    answers = { mode: state.mode };
  }

  return (
    <VisitChecklist
      {...props}
      account={{ answers, announcement: saved ? visitChecksSavedMessage(saved) : "" }}
    />
  );
}
