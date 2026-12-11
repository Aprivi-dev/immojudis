"use client";

import { useState, type ComponentProps } from "react";
import type { PreparationStepsDone } from "@/lib/favorite-dossier-shared";
import { SalePreparationSteps, type PreparationProgress } from "./SalePreparationSteps";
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
  const { dossier, savedCeiling, save } = useSaleDossier(saleId);
  /**
   * Les cases telles que le clic les a laissées, le temps de l'enregistrement : en cas d'échec, elles
   * reviennent à l'état enregistré (le message d'erreur est celui de « Mon dossier »).
   */
  const [pending, setPending] = useState<PreparationStepsDone | null>(null);
  const done = pending ?? dossier?.preparationSteps ?? null;

  const progress: PreparationProgress | null = dossier?.followed
    ? {
        ceilingSaved: savedCeiling != null,
        hearingOver: dossier.personalStatus === "won" || dossier.personalStatus === "lost",
        checks: done
          ? {
              done,
              busy: save.isPending,
              onToggle: (step) => {
                if (save.isPending) return;
                const next = { ...done, [step]: !done[step] };
                setPending(next);
                save.mutate({ preparationSteps: next }, { onSettled: () => setPending(null) });
              },
            }
          : null,
      }
    : null;

  return <SalePreparationSteps {...props} progress={progress} />;
}
