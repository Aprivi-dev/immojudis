"use client";

import { useState, type ComponentProps } from "react";
import type { FavoriteDossier } from "@/lib/favorite-dossier-shared";
import { trackProductEvent } from "@/lib/product-events";
import { visitChecksSavedMessage, type VisitChecksSaved } from "@/lib/visit-checklist";
import type { VisitChecks } from "@/lib/visit-checks";
import { useSaleDossier } from "./use-sale-dossier";
import { VisitChecklist, type VisitChecklistAnswers } from "./VisitChecklist";

/**
 * Ce que le compte voit de ses réponses, d'après « Mon dossier » et son droit
 * (`workspace.visitChecks` : offre Analyse, ou vente débloquée). Les réponses ne s'enregistrent que
 * sur une vente suivie ; sans le droit, celles déjà enregistrées restent lisibles et effaçables.
 * `null` : dossier pas encore lu.
 */
function accountAnswers({
  dossier,
  entitled,
  busy,
  saveAnswers,
}: {
  dossier: FavoriteDossier | null;
  entitled: boolean;
  busy: boolean;
  saveAnswers: (next: VisitChecks, outcome: VisitChecksSaved) => void;
}): VisitChecklistAnswers | null {
  if (!dossier) return null;
  if (!dossier.followed) return { mode: entitled ? "follow" : "invite" };
  const checks = dossier.visitChecks ?? {};
  if (entitled) {
    return {
      mode: "edit",
      checks,
      busy,
      onAnswer: (key, answer) => {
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
  }
  if (!Object.keys(checks).length) return { mode: "invite" };
  return { mode: "readOnly", checks, busy, onErase: () => saveAnswers({}, "erased") };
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
  // Chaque clic envoie toutes les réponses, à partir de celles déjà posées : les enregistrements du
  // dossier passent l'un après l'autre, le dernier fait foi. TanStack Query ne rappelle `onSuccess`
  // que pour la dernière demande.
  const saveAnswers = (next: VisitChecks, outcome: VisitChecksSaved) => {
    setSaved(null);
    save.mutate({ visitChecks: next }, { onSuccess: () => setSaved(outcome) });
  };
  const answers = accountAnswers({ dossier, entitled, busy: save.isPending, saveAnswers });

  return (
    <VisitChecklist
      {...props}
      account={{ answers, announcement: saved ? visitChecksSavedMessage(saved) : "" }}
    />
  );
}
