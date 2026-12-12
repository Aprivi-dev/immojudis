"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  isPrintingList,
  printList,
  printListStyle,
  releasePrintList,
} from "@/components/sale-detail/print-list";
import {
  SALE_DETAIL_PIECES_HREF,
  VISIT_CHECKLIST_ID,
} from "@/components/sale-detail/sale-detail-anchors";
import { reportVisitChecklistOpened } from "@/components/sale-detail/visit-checklist-event";
import { requestWorksBreakdownOpen } from "@/components/sale-detail/works-breakdown-open";
import { Button } from "@/components/ui/primitives";
import { useAnalysisCheckoutOpen } from "@/hooks/use-analysis-checkout-open";
import { trackProductEvent } from "@/lib/product-events";
import type { AuctionSale } from "@/lib/types";
import {
  VISIT_CHECK_LABELS,
  VISIT_CHECK_MEANINGS,
  VISIT_CHECK_QUESTION,
  VISIT_CHECKLIST_INTRO,
  VISIT_CHECKS_ERASE_CONFIRM_LABEL,
  VISIT_CHECKS_ERASE_LABEL,
  VISIT_CHECKS_ERASE_WARNING,
  VISIT_CHECKS_FOLLOW,
  VISIT_CHECKS_INTRO,
  VISIT_CHECKS_INVITE,
  VISIT_CHECKS_NOTICE,
  VISIT_CHECKS_READ_ONLY,
  VISIT_GUIDE,
  VISIT_WORKS_ADD_LABEL,
  VISIT_WORKS_OPEN_LABEL,
  visitChecklist,
  visitWorksMessage,
  visitWorksPostName,
  type VisitChecklistLine,
  type VisitChecklistTarget,
} from "@/lib/visit-checklist";
import {
  VISIT_CHECK_VALUES,
  VISIT_CHECKLIST_TITLE,
  type VisitCheckKey,
  type VisitCheckValue,
  type VisitChecks,
} from "@/lib/visit-checks";
import {
  addEmptyWorksBreakdownPost,
  type WorksBreakdownAddition,
  type WorksBreakdownItem,
  type WorksBreakdownPost,
} from "@/lib/works-breakdown";
import styles from "./SaleOverview.module.css";

/** Où mène une ligne liée ; une cible absente de la fiche laisse la ligne sans lien. */
type ChecklistHrefs = Partial<Record<VisitChecklistTarget, string>>;

function ChecklistLine({ line, hrefs }: { line: VisitChecklistLine; hrefs: ChecklistHrefs }) {
  const href = line.target ? hrefs[line.target] : undefined;
  return href ? (
    <a href={href} className={styles.checklistLink}>
      {line.text}
    </a>
  ) : (
    line.text
  );
}

/** « Effacer mes réponses », confirmé sur place. */
export type VisitChecksErase = {
  /** Efface toutes les réponses, une fois l'effacement confirmé. */
  onConfirm: () => void;
  /** Le dernier effacement a échoué : « Effacer mes réponses » reprend le focus en réapparaissant. */
  failed: boolean;
};

/**
 * Les réponses « Vu » / « Pas pu voir » du compte connecté (`VisitChecklistForAccount`) :
 * - `edit` : le compte a le droit et suit la vente ; deux boutons par ligne qui porte une clé ;
 * - `readOnly` : le compte garde des réponses sans pouvoir les modifier ; elles s'affichent. Il a perdu
 *   le droit (`erase`) : il peut les effacer. Son droit n'est pas connu (`erase: null`) : rien d'autre ;
 * - `follow` : le compte a le droit, la vente n'est pas suivie ; la phrase qui le dit ;
 * - `invite` : le compte n'a ni le droit ni réponse ; l'invitation, si l'offre Analyse s'achète.
 */
export type VisitChecklistAnswers =
  | {
      mode: "edit";
      checks: VisitChecks;
      /**
       * La réponse cliquée en dernier, tant qu'elle s'enregistre (un autre clic reste accepté : il passe
       * à la suite) ; `null` : rien en cours.
       */
      busy: { key: VisitCheckKey; value: VisitCheckValue } | null;
      /** La réponse cliquée ; celle déjà posée sur la ligne se retire. */
      onAnswer: (key: VisitCheckKey, answer: VisitCheckValue) => void;
    }
  | { mode: "readOnly"; checks: VisitChecks; erase: VisitChecksErase | null }
  | { mode: "follow" }
  | { mode: "invite" };

export type VisitChecklistAccount = {
  /** `null` : rien à montrer (dossier pas encore lu, ou ni droit, ni réponse, ni invitation). */
  answers: VisitChecklistAnswers | null;
  /** Le dernier enregistrement réussi, dit par la seule région vivante des réponses ; "" : rien. */
  announcement: string;
};

/** L'élément qui porte le texte d'une ligne, et nomme le groupe de ses réponses. */
const answerLineId = (key: VisitCheckKey) => `liste-visite-${key}`;
/** La question, la même pour chaque ligne, qui suit le texte de la ligne dans le nom du groupe. */
const QUESTION_ID = "liste-visite-question";

/** Les réponses d'une ligne : deux puces à bascule, ou la réponse enregistrée en lecture seule. */
function LineAnswers({
  check,
  answers,
}: {
  check: VisitCheckKey;
  answers: Extract<VisitChecklistAnswers, { checks: VisitChecks }>;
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
  const { busy } = answers;
  return (
    <div
      role="group"
      aria-labelledby={`${answerLineId(check)} ${QUESTION_ID}`}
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
          onClick={() => answers.onAnswer(check, value)}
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
function AnswersInvite() {
  const checkoutOpen = useAnalysisCheckoutOpen();
  if (checkoutOpen !== true) return null;
  return (
    <p className={`${styles.muted} print:hidden`}>
      {VISIT_CHECKS_INVITE}{" "}
      <Link href="/offres" className="underline underline-offset-4">
        Découvrir l’offre Analyse
      </Link>
    </p>
  );
}

/**
 * « Effacer mes réponses », confirmé sur place (rien de modal) : le premier clic affiche
 * l'avertissement et deux boutons, le focus va sur « Confirmer l’effacement ». « Annuler » ou Échap
 * remettent le bouton et lui rendent le focus. L'effacement confirmé envoie le focus au titre de la
 * liste (`focusTitle`) : ce bloc disparaît avec les réponses.
 */
function EraseAnswers({ erase, focusTitle }: { erase: VisitChecksErase; focusTitle: () => void }) {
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
        <Button
          ref={confirmButton}
          aria-describedby={warningId}
          onClick={() => {
            erase.onConfirm();
            focusTitle();
          }}
        >
          {VISIT_CHECKS_ERASE_CONFIRM_LABEL}
        </Button>
        <Button onClick={() => confirm(false)}>Annuler</Button>
      </div>
    </div>
  );
}

/** Au-dessus des rubriques, hors impression : ce que le compte peut faire de ses réponses. */
function AnswersNotice({
  answers,
  focusTitle,
}: {
  answers: VisitChecklistAnswers;
  focusTitle: () => void;
}) {
  switch (answers.mode) {
    case "follow":
      return <p className={`${styles.muted} print:hidden`}>{VISIT_CHECKS_FOLLOW}</p>;
    case "invite":
      return <AnswersInvite />;
    case "edit":
      return (
        <p className={`${styles.muted} print:hidden`}>
          {VISIT_CHECKS_INTRO} {VISIT_CHECKS_NOTICE} <PrivacyLink />
        </p>
      );
    case "readOnly":
      return answers.erase ? (
        <div className="grid justify-items-start gap-2 print:hidden">
          <p className={styles.muted}>
            {VISIT_CHECKS_READ_ONLY} {VISIT_CHECKS_NOTICE} <PrivacyLink />
          </p>
          <EraseAnswers erase={answers.erase} focusTitle={focusTitle} />
        </div>
      ) : (
        <p className={`${styles.muted} print:hidden`}>
          {VISIT_CHECKS_NOTICE} <PrivacyLink />
        </p>
      );
  }
}

/**
 * Le retour du dernier clic sur « Ajouter au détail des travaux », affiché sous la ligne cliquée
 * (`line`, le texte de la ligne). `click` numérote les clics : un même retour est réécrit, donc
 * annoncé de nouveau.
 */
type WorksFeedback = { line: string; outcome: WorksBreakdownAddition["outcome"]; click: number };

/**
 * « Ma liste pour la visite » (étape « Démarches ») : rubriques repliées (`<details>` natifs) et
 * bouton d'impression. Ouverte à quiconque voit la fiche complète (compte connecté, annonce
 * exemple) ; rien pour une vente passée, reportée ou annulée. Quand le détail des travaux existe,
 * les lignes du bien qui portent un poste l'y ajoutent, vide : le total et le budget ne changent pas.
 * Pour un compte connecté (`account`), les réponses « Vu » / « Pas pu voir » des lignes qui portent
 * une clé. L'impression n'en montre rien : la liste imprimée reste une liste à cocher à la main.
 */
export function VisitChecklist({
  sale,
  ceiling,
  dateBlocked = false,
  typeToConfirm,
  worksPanel,
  worksBreakdown = [],
  onWorksPostAdd,
  account = null,
}: {
  sale: AuctionSale;
  /** Le plafond de la vente, comme pour la liste des étapes ; `null` sans plafond. */
  ceiling: { href: string; term: string } | null;
  dateBlocked?: boolean;
  /** Le type de bien est à confirmer (`propertyTypeToConfirm`). */
  typeToConfirm: boolean;
  /** Le détail des travaux (`#works`) existe : données de la vente ouvertes. */
  worksPanel: boolean;
  /** Les postes du détail des travaux, et l'enregistrement des postes seuls, sans le budget. */
  worksBreakdown: readonly WorksBreakdownItem[] | undefined;
  onWorksPostAdd: (items: WorksBreakdownItem[]) => void;
  /** Le compte connecté et ses réponses (`VisitChecklistForAccount`) ; `null` : la liste de tous. */
  account?: VisitChecklistAccount | null;
}) {
  // La liste démontée ne laisse pas sa désignation d'impression sur la page.
  useEffect(() => () => releasePrintList(VISIT_CHECKLIST_ID), []);
  const [worksFeedback, setWorksFeedback] = useState<WorksFeedback | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const checklist = visitChecklist({
    sale,
    ceilingTerm: ceiling?.term ?? null,
    dateBlocked,
    typeToConfirm,
  });
  if (!checklist) return null;
  const answers = account?.answers ?? null;
  const lineAnswers = answers && "checks" in answers ? answers : null;
  const hrefs: ChecklistHrefs = {
    visit: "#rendez-vous",
    pieces: SALE_DETAIL_PIECES_HREF,
    works: worksPanel ? "#works" : undefined,
    ceiling: ceiling?.href,
  };
  const addWorksPost = (line: string, post: WorksBreakdownPost) => {
    const addition = addEmptyWorksBreakdownPost(worksBreakdown, post);
    if (addition.outcome === "added") {
      onWorksPostAdd(addition.items);
      trackProductEvent("visit_works_line_added");
    }
    setWorksFeedback((last) => ({
      line,
      outcome: addition.outcome,
      click: (last?.click ?? 0) + 1,
    }));
  };

  return (
    <section
      id={VISIT_CHECKLIST_ID}
      className={styles.card}
      aria-labelledby="visit-checklist-title"
    >
      <style>{printListStyle(VISIT_CHECKLIST_ID)}</style>
      <div className={styles.cardHead}>
        {/* Focalisable par le script seulement : il y reçoit le focus après « Effacer mes réponses ». */}
        <h3 id="visit-checklist-title" ref={title} tabIndex={-1}>
          {VISIT_CHECKLIST_TITLE}
        </h3>
        <Button className="print:hidden" onClick={() => printList(VISIT_CHECKLIST_ID)}>
          Imprimer la liste
        </Button>
      </div>
      <p className={styles.muted}>{VISIT_CHECKLIST_INTRO}</p>
      <p className={styles.checklistDate}>
        <ChecklistLine line={checklist.date} hrefs={hrefs} />
      </p>
      {answers ? (
        <AnswersNotice answers={answers} focusTitle={() => title.current?.focus()} />
      ) : null}
      {account ? (
        // Montée vide avec la liste du compte : elle dit ensuite chaque enregistrement réussi.
        <p role="status" className="sr-only">
          {account.announcement}
        </p>
      ) : null}
      {lineAnswers?.mode === "edit" ? (
        <span id={QUESTION_ID} hidden>
          {VISIT_CHECK_QUESTION}
        </span>
      ) : null}
      <div>
        {checklist.rubrics.map((rubric) => (
          <details
            key={rubric.id}
            className={styles.checklistRubric}
            onToggle={(event) => {
              // Les rubriques ouvertes par « Imprimer la liste » ne sont pas une ouverture.
              if (event.currentTarget.open && !isPrintingList(VISIT_CHECKLIST_ID)) {
                reportVisitChecklistOpened(sale.id);
              }
            }}
          >
            <summary>{rubric.title}</summary>
            <ul>
              {rubric.lines.map((line) => {
                const works = worksPanel ? line.works : undefined;
                const feedback = worksFeedback?.line === line.text ? worksFeedback : null;
                const worksAction = works ? (
                  <button
                    type="button"
                    className={styles.checklistAction}
                    aria-label={`${VISIT_WORKS_ADD_LABEL} : ${visitWorksPostName(works)}`}
                    onClick={() => addWorksPost(line.text, works)}
                  >
                    {VISIT_WORKS_ADD_LABEL}
                  </button>
                ) : null;
                return (
                  <li key={line.text}>
                    {line.check ? (
                      // La même structure avec ou sans réponses : l'arrivée du dossier ne démonte pas
                      // « Ajouter au détail des travaux ». Sans réponses, le texte et le bouton restent
                      // sur la même ligne.
                      <div className={lineAnswers ? styles.checklistAnswerLine : undefined}>
                        <span
                          id={answerLineId(line.check)}
                          className={lineAnswers ? styles.checklistAnswerText : undefined}
                        >
                          <ChecklistLine line={line} hrefs={hrefs} />
                        </span>
                        {lineAnswers ? (
                          <LineAnswers check={line.check} answers={lineAnswers} />
                        ) : null}
                        {worksAction}
                      </div>
                    ) : (
                      <>
                        <ChecklistLine line={line} hrefs={hrefs} />
                        {worksAction}
                      </>
                    )}
                    {works ? (
                      <>
                        {/* Présente et vide avant le clic : seul le retour de la ligne cliquée s'y
                            écrit. Chaque clic le réécrit (`key`) : un même retour est réannoncé. */}
                        <p role="status" className={`${styles.muted} pb-2 empty:pb-0 print:hidden`}>
                          {feedback ? (
                            <span key={feedback.click}>
                              {visitWorksMessage(feedback.outcome, works)}
                              {feedback.outcome === "added" ? (
                                <>
                                  {" "}
                                  <a
                                    href={hrefs.works}
                                    className={styles.checklistLink}
                                    onClick={requestWorksBreakdownOpen}
                                  >
                                    {VISIT_WORKS_OPEN_LABEL}
                                  </a>
                                </>
                              ) : null}
                            </span>
                          ) : null}
                        </p>
                      </>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </details>
        ))}
      </div>
      <p className={styles.muted}>{checklist.footer}</p>
      <p className={styles.muted}>
        <Link href={VISIT_GUIDE.href} className={styles.checklistLink}>
          {VISIT_GUIDE.label}
        </Link>
      </p>
    </section>
  );
}
