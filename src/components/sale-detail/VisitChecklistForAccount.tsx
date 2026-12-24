"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/primitives";
import { useAnalysisCheckoutOpen } from "@/hooks/use-analysis-checkout-open";
import type { FavoriteDossier } from "@/lib/favorite-dossier-shared";
import { offersPathFromSale } from "@/lib/navigation";
import { trackProductEvent } from "@/lib/product-events";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { SaleUnlockStatus } from "@/lib/sale-unlocks";
import {
  VISIT_CHECK_LABELS,
  VISIT_CHECK_MEANINGS,
  VISIT_CHECK_QUESTION,
  VISIT_CHECKS_ERASE_CONFIRM_LABEL,
  VISIT_CHECKS_ERASE_LABEL,
  VISIT_CHECKS_ERASE_WARNING,
  VISIT_CHECKS_FOLLOW,
  VISIT_CHECKS_INTRO,
  VISIT_CHECKS_INVITE,
  VISIT_CHECKS_NOTICE,
  VISIT_CHECKS_READ_ONLY,
  visitChecksSavedMessage,
  type VisitChecksSaved,
} from "@/lib/visit-checklist";
import {
  VISIT_CHECK_VALUES,
  type VisitCheckKey,
  type VisitCheckValue,
  type VisitChecks,
} from "@/lib/visit-checks";
import styles from "./SaleOverview.module.css";
import { useSaleDossier } from "./use-sale-dossier";
import { VisitChecklist } from "./VisitChecklist";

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

/** Une réponse cliquée : la ligne, et le bouton. */
type Answer = { key: VisitCheckKey; value: VisitCheckValue };

/** « Effacer mes réponses », confirmé sur place. */
type Erase = {
  /** Efface toutes les réponses, une fois l'effacement confirmé. */
  onConfirm: () => void;
  /** Le dernier effacement a échoué : « Effacer mes réponses » reprend le focus en réapparaissant. */
  failed: boolean;
};

/**
 * Ce que le compte voit de ses réponses :
 * - `edit` : le compte a le droit et suit la vente ; deux boutons par ligne qui porte une clé ;
 * - `readOnly` : le compte garde des réponses sans pouvoir les modifier ; elles s'affichent. Il a perdu
 *   le droit (`erasable`) : il peut les effacer. Son droit n'est pas connu : rien d'autre ;
 * - `follow` : le compte a le droit, la vente n'est pas suivie ; la phrase qui le dit ;
 * - `invite` : le compte n'a ni le droit ni réponse ; l'invitation, si l'offre Analyse s'achète.
 */
type AccountAnswers =
  | { mode: "edit"; checks: VisitChecks }
  | { mode: "readOnly"; checks: VisitChecks; erasable: boolean }
  | { mode: "follow" }
  | { mode: "invite" };

/**
 * D'après « Mon dossier » et le droit. Les réponses ne s'enregistrent que sur une vente suivie ; sans
 * le droit, celles déjà enregistrées restent lisibles et effaçables ; tant que le droit n'est pas
 * connu, elles restent lisibles, sans rien d'autre. `null` : rien à montrer (dossier pas encore lu, ou
 * droit pas connu et aucune réponse).
 */
function accountAnswers(
  dossier: FavoriteDossier | null,
  entitled: boolean | null,
): AccountAnswers | null {
  if (!dossier) return null;
  const checks = dossier.visitChecks ?? {};
  const answered = Object.keys(checks).length > 0;
  if (entitled === null) return answered ? { mode: "readOnly", checks, erasable: false } : null;
  if (!dossier.followed) return { mode: entitled ? "follow" : "invite" };
  if (entitled) return { mode: "edit", checks };
  return answered ? { mode: "readOnly", checks, erasable: true } : { mode: "invite" };
}

/** La question, la même pour chaque ligne, qui suit le texte de la ligne dans le nom du groupe. */
const QUESTION_ID = "liste-visite-question";

/**
 * Les réponses d'une ligne, à côté de son texte (`textId`) : deux puces à bascule, ou la réponse
 * enregistrée en lecture seule.
 */
function LineAnswers({
  check,
  textId,
  answers,
  busy,
  onAnswer,
}: {
  check: VisitCheckKey;
  textId: string;
  answers: Extract<AccountAnswers, { checks: VisitChecks }>;
  /**
   * La réponse cliquée en dernier, tant qu'elle s'enregistre (un autre clic reste accepté : il passe à
   * la suite) ; `null` : rien en cours.
   */
  busy: Answer | null;
  /** La réponse cliquée ; celle déjà posée sur la ligne se retire. */
  onAnswer: (answer: Answer) => void;
}) {
  const answer = answers.checks[check];
  if (answers.mode === "readOnly") {
    return answer ? (
      <p className="py-1 print:hidden">
        <span className="font-semibold">
          <span className="sr-only">Votre réponse : </span>
          {VISIT_CHECK_LABELS[answer]}
        </span>
        <span className="sr-only"> ({VISIT_CHECK_MEANINGS[answer]})</span>
      </p>
    ) : null;
  }
  return (
    <div
      role="group"
      aria-labelledby={`${textId} ${QUESTION_ID}`}
      className={`${styles.checklistAnswers} print:hidden`}
    >
      {VISIT_CHECK_VALUES.map((value) => (
        <button
          key={value}
          type="button"
          className={styles.checklistAnswer}
          aria-pressed={answer === value}
          // `aria-busy` plutôt que `disabled` : le bouton garde le focus pendant l'enregistrement.
          aria-busy={busy?.key === check && busy.value === value ? true : undefined}
          onClick={() => onAnswer({ key: check, value })}
        >
          {/* `data-label` : la feuille de styles réserve la largeur de la puce choisie. */}
          <span data-label={VISIT_CHECK_LABELS[value]}>
            <span>{VISIT_CHECK_LABELS[value]}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

function PrivacyLink() {
  return (
    <Link href="/privacy" className="underline underline-offset-4">
      Confidentialité
    </Link>
  );
}

/** L'invitation d'un compte sans le droit ni réponse : seulement quand l'offre Analyse s'achète. */
function AnswersInvite({ saleId }: { saleId: string }) {
  const checkoutOpen = useAnalysisCheckoutOpen();
  if (checkoutOpen !== true) return null;
  return (
    <p className={`${styles.muted} print:hidden`}>
      {VISIT_CHECKS_INVITE}{" "}
      <Link href={offersPathFromSale(saleId)} className="underline underline-offset-4">
        Découvrir l’offre Analyse
      </Link>
    </p>
  );
}

/**
 * « Effacer mes réponses », confirmé sur place (rien de modal) : le premier clic affiche
 * l'avertissement et deux boutons, le focus va sur « Confirmer l’effacement ». « Annuler » ou Échap
 * remettent le bouton et lui rendent le focus.
 */
function EraseAnswers({ erase }: { erase: Erase }) {
  const [confirming, setConfirming] = useState(false);
  const eraseButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const warningId = useId();
  // Un effacement en échec rend les réponses, et ce bouton avec elles : il reprend le focus.
  useEffect(() => {
    if (erase.failed) eraseButton.current?.focus();
  }, [erase.failed]);
  const confirm = (next: boolean) => {
    flushSync(() => setConfirming(next));
    (next ? confirmButton : eraseButton).current?.focus();
  };
  if (!confirming) {
    return (
      <Button ref={eraseButton} onClick={() => confirm(true)}>
        {VISIT_CHECKS_ERASE_LABEL}
      </Button>
    );
  }
  return (
    <div
      className="grid justify-items-start gap-2"
      onKeyDown={(event) => {
        if (event.key === "Escape") confirm(false);
      }}
    >
      <p id={warningId}>{VISIT_CHECKS_ERASE_WARNING}</p>
      <div className="flex flex-wrap gap-2">
        <Button ref={confirmButton} aria-describedby={warningId} onClick={erase.onConfirm}>
          {VISIT_CHECKS_ERASE_CONFIRM_LABEL}
        </Button>
        <Button onClick={() => confirm(false)}>Annuler</Button>
      </div>
    </div>
  );
}

/** Au-dessus des rubriques, hors impression : ce que le compte peut faire de ses réponses. */
function AnswersNotice({
  saleId,
  answers,
  erase,
}: {
  saleId: string;
  answers: AccountAnswers;
  erase: Erase;
}) {
  switch (answers.mode) {
    case "follow":
      return <p className={`${styles.muted} print:hidden`}>{VISIT_CHECKS_FOLLOW}</p>;
    case "invite":
      return <AnswersInvite saleId={saleId} />;
    case "edit":
      return (
        <p className={`${styles.muted} print:hidden`}>
          {VISIT_CHECKS_INTRO} {VISIT_CHECKS_NOTICE} <PrivacyLink />
        </p>
      );
    case "readOnly":
      return answers.erasable ? (
        <div className="grid justify-items-start gap-2 print:hidden">
          <p className={styles.muted}>
            {VISIT_CHECKS_READ_ONLY} {VISIT_CHECKS_NOTICE} <PrivacyLink />
          </p>
          <EraseAnswers erase={erase} />
        </div>
      ) : (
        <p className={`${styles.muted} print:hidden`}>
          {VISIT_CHECKS_NOTICE} <PrivacyLink />
        </p>
      );
  }
}

/**
 * « Ma liste pour la visite » pour un compte connecté : ses réponses « Vu » / « Pas pu voir » aux
 * lignes qui portent une clé, enregistrées sur le favori (même requête que « Mon dossier »,
 * `useSaleDossier`). Une réponse se lit dès le clic ; un échec la remet à l'état d'avant et le dit.
 * L'impression n'en montre rien : la liste imprimée reste une liste à cocher à la main.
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
  const title = useRef<HTMLHeadingElement>(null);
  const [saved, setSaved] = useState<VisitChecksSaved | null>(null);
  const [clicked, setClicked] = useState<Answer | null>(null);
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
  const answers = accountAnswers(dossier, entitled);
  const onAnswer = ({ key, value }: Answer) => {
    setClicked({ key, value });
    if (dossier?.visitChecks?.[key] === value) {
      send({ visitCheck: { key } }, "removed");
    } else {
      trackProductEvent("visit_check_answered");
      send({ visitCheck: { key, value } }, value);
    }
  };
  const erase: Erase = {
    onConfirm: () => {
      setEraseFailed(false);
      send({ visitChecks: {} }, "erased", () => setEraseFailed(true));
      // Le bloc qui avait le focus disparaît avec les réponses.
      title.current?.focus();
    },
    failed: eraseFailed,
  };
  const busy = save.isPending ? clicked : null;

  return (
    <VisitChecklist
      {...props}
      account={{
        titleRef: title,
        notice: (
          <>
            {answers ? <AnswersNotice saleId={saleId} answers={answers} erase={erase} /> : null}
            {/* Montée vide avec la liste du compte : elle dit ensuite chaque enregistrement réussi. */}
            <p role="status" className="sr-only">
              {saved ? visitChecksSavedMessage(saved) : ""}
            </p>
            {answers?.mode === "edit" ? (
              <span id={QUESTION_ID} hidden>
                {VISIT_CHECK_QUESTION}
              </span>
            ) : null}
          </>
        ),
        lineAnswers:
          answers && "checks" in answers
            ? (check, textId) => (
                <LineAnswers
                  check={check}
                  textId={textId}
                  answers={answers}
                  busy={busy}
                  onAnswer={onAnswer}
                />
              )
            : undefined,
      }}
    />
  );
}
