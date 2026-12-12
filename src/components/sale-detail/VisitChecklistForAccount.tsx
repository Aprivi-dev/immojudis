"use client";

import { useState, type ComponentProps } from "react";
import type { FavoriteDossier } from "@/lib/favorite-dossier-shared";
import { trackProductEvent } from "@/lib/product-events";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { SaleUnlockStatus } from "@/lib/sale-unlocks";
import { visitChecksSavedMessage, type VisitChecksSaved } from "@/lib/visit-checklist";
import type { VisitCheckKey, VisitCheckValue } from "@/lib/visit-checks";
import { useSaleDossier } from "./use-sale-dossier";
import {
  VisitChecklist,
  type VisitChecklistAnswers,
  type VisitChecksErase,
} from "./VisitChecklist";

/**
 * Le droit `workspace.visitChecks` du compte sur la vente affichée : compris dans l'offre Analyse
 * (`analysis`), ouvert par le déblocage de la vente (`unlocked`), fermé sur la fiche gratuite. `null` :
 * pas connu, quand la fiche gratuite s'affiche alors que l'état du déblocage n'a pas pu être lu
 * (`unlockStatus` absent) ou dit la vente débloquée (la fiche débloquée n'est pas encore là).
 */
export function visitChecksEntitled(
  access: SaleAccessMode,
  unlockStatus: SaleUnlockStatus | null,
): boolean | null {
  if (access !== "discovery") return true;
  return !unlockStatus || unlockStatus.unlocked ? null : false;
}

/**
 * Ce que le compte voit de ses réponses, d'après « Mon dossier » et son droit. Les réponses ne
 * s'enregistrent que sur une vente suivie ; sans le droit, celles déjà enregistrées restent lisibles
 * et effaçables ; tant que le droit n'est pas connu, elles restent lisibles, sans rien d'autre.
 * `null` : dossier pas encore lu.
 */
function accountAnswers({
  dossier,
  entitled,
  busy,
  onAnswer,
  erase,
}: {
  dossier: FavoriteDossier | null;
  entitled: boolean | null;
  busy: { key: VisitCheckKey; value: VisitCheckValue } | null;
  onAnswer: (key: VisitCheckKey, answer: VisitCheckValue, current?: VisitCheckValue) => void;
  erase: VisitChecksErase;
}): VisitChecklistAnswers | null {
  if (!dossier) return null;
  const checks = dossier.visitChecks ?? {};
  const answered = Object.keys(checks).length > 0;
  if (entitled === null) return answered ? { mode: "readOnly", checks, erase: null } : null;
  if (!dossier.followed) return { mode: entitled ? "follow" : "invite" };
  if (entitled) {
    return {
      mode: "edit",
      checks,
      busy,
      onAnswer: (key, answer) => onAnswer(key, answer, checks[key]),
    };
  }
  return answered ? { mode: "readOnly", checks, erase } : { mode: "invite" };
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
  /**
   * Le compte a le droit d'enregistrer des réponses sur cette vente (`visitChecksEntitled`) ; `null` :
   * pas connu.
   */
  entitled: boolean | null;
} & Omit<ComponentProps<typeof VisitChecklist>, "account">) {
  const { dossier, save } = useSaleDossier(saleId);
  const [saved, setSaved] = useState<VisitChecksSaved | null>(null);
  const [clicked, setClicked] = useState<{ key: VisitCheckKey; value: VisitCheckValue } | null>(
    null,
  );
  const [eraseFailed, setEraseFailed] = useState(false);
  // TanStack Query ne rappelle `onSuccess` et `onError` que pour la dernière demande.
  const send = (
    changes: Parameters<typeof save.mutate>[0],
    outcome: VisitChecksSaved,
    onError?: () => void,
  ) => {
    setSaved(null);
    save.mutate(changes, { onSuccess: () => setSaved(outcome), onError });
  };
  const answers = accountAnswers({
    dossier,
    entitled,
    busy: save.isPending ? clicked : null,
    // Une seule ligne par envoi : le dossier y ajoute les autres réponses au moment où il part.
    onAnswer: (key, answer, current) => {
      setClicked({ key, value: answer });
      if (current === answer) {
        send({ visitCheck: { key } }, "removed");
      } else {
        trackProductEvent("visit_check_answered");
        send({ visitCheck: { key, value: answer } }, answer);
      }
    },
    erase: {
      onConfirm: () => {
        setEraseFailed(false);
        send({ visitChecks: {} }, "erased", () => setEraseFailed(true));
      },
      failed: eraseFailed,
    },
  });

  return (
    <VisitChecklist
      {...props}
      account={{ answers, announcement: saved ? visitChecksSavedMessage(saved) : "" }}
    />
  );
}
