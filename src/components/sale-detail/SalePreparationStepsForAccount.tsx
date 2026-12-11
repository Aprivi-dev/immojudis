"use client";

import { useState, type ComponentProps } from "react";
import type { PreparationStepKey } from "@/lib/favorite-dossier-shared";
import {
  SalePreparationSteps,
  preparationState,
  type PreparationProgress,
} from "./SalePreparationSteps";
import { useSaleDossier } from "./use-sale-dossier";

/**
 * La liste des étapes pour un compte connecté. « Mon dossier » de la vente (même requête que la carte,
 * `useSaleDossier`) marque l'enchère plafond enregistrée, met l'après-audience au premier plan quand
 * la vente est remportée ou non, et donne les cases des étapes à cocher. Sans suivi de la vente, la
 * liste est celle de tous : aucune case.
 */
export function SalePreparationStepsForAccount({
  saleId,
  ...props
}: { saleId: string } & Omit<ComponentProps<typeof SalePreparationSteps>, "progress">) {
  const { dossier, save } = useSaleDossier(saleId);
  const state = preparationState(dossier);
  const [saved, setSaved] = useState<{ step: PreparationStepKey; done: boolean } | null>(null);
  // Les cases telles que les clics les ont laissées : `useSaleDossier` les pose dans le dossier dès le
  // clic (la barre du bas les lit aussi) et les remet à l'état d'avant si l'enregistrement échoue.
  const done = state?.done ?? null;

  const progress: PreparationProgress | null = state
    ? {
        ceilingSaved: state.ceilingSaved,
        hearingOver: state.hearingOver,
        checks: done
          ? {
              done,
              busy: save.isPending,
              saved,
              onToggle: (step) => {
                // Chaque clic envoie la liste entière, à partir des cases déjà cochées : les
                // enregistrements du dossier passent l'un après l'autre, le dernier fait foi.
                const next = { ...done, [step]: !done[step] };
                setSaved(null);
                // TanStack Query ne rappelle cette fonction que pour la dernière demande.
                save.mutate(
                  { preparationSteps: next },
                  { onSuccess: () => setSaved({ step, done: next[step] }) },
                );
              },
            }
          : null,
      }
    : null;

  return <SalePreparationSteps {...props} progress={progress} />;
}
