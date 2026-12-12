"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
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
import { Badge, Button } from "@/components/ui/primitives";
import { useAnalysisCheckoutOpen } from "@/hooks/use-analysis-checkout-open";
import { trackProductEvent } from "@/lib/product-events";
import type { AuctionSale } from "@/lib/types";
import {
  VISIT_CHECK_LABELS,
  VISIT_CHECKLIST_INTRO,
  VISIT_CHECKS_ERASE_LABEL,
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

/**
 * Les réponses « Vu » / « Pas pu voir » du compte connecté (`VisitChecklistForAccount`) :
 * - `edit` : le compte a le droit et suit la vente ; deux boutons par ligne qui porte une clé ;
 * - `readOnly` : le compte a perdu le droit et garde des réponses ; elles s'affichent, et s'effacent ;
 * - `follow` : le compte a le droit, la vente n'est pas suivie ; la phrase qui le dit ;
 * - `invite` : le compte n'a ni le droit ni réponse ; l'invitation, si l'offre Analyse s'achète.
 */
export type VisitChecklistAnswers =
  | {
      mode: "edit";
      checks: VisitChecks;
      /** Un enregistrement du dossier est en cours (un clic reste accepté : il passe à la suite). */
      busy: boolean;
      /** La réponse cliquée ; celle déjà posée sur la ligne se retire. */
      onAnswer: (key: VisitCheckKey, answer: VisitCheckValue) => void;
    }
  | { mode: "readOnly"; checks: VisitChecks; busy: boolean; onErase: () => void }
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
        <Badge>
          <span className="sr-only">Votre réponse : </span>
          {VISIT_CHECK_LABELS[answer]}
        </Badge>
      </p>
    ) : null;
  }
  return (
    <div
      role="group"
      aria-labelledby={answerLineId(check)}
      className={`${styles.checklistAnswers} print:hidden`}
    >
      {VISIT_CHECK_VALUES.map((value) => (
        <button
          key={value}
          type="button"
          className={styles.checklistAnswer}
          aria-pressed={answer === value}
          // `aria-busy` plutôt que `disabled` : le bouton garde le focus pendant l'enregistrement.
          aria-busy={answers.busy}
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

/** Au-dessus des rubriques, hors impression : ce que le compte peut faire de ses réponses. */
function AnswersNotice({ answers }: { answers: VisitChecklistAnswers }) {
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
      return (
        <div className="grid justify-items-start gap-2 print:hidden">
          <p className={styles.muted}>
            {VISIT_CHECKS_READ_ONLY} {VISIT_CHECKS_NOTICE} <PrivacyLink />
          </p>
          <Button aria-busy={answers.busy} onClick={answers.onErase}>
            {VISIT_CHECKS_ERASE_LABEL}
          </Button>
        </div>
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
        <h3 id="visit-checklist-title">{VISIT_CHECKLIST_TITLE}</h3>
        <Button className="print:hidden" onClick={() => printList(VISIT_CHECKLIST_ID)}>
          Imprimer la liste
        </Button>
      </div>
      <p className={styles.muted}>{VISIT_CHECKLIST_INTRO}</p>
      <p className={styles.checklistDate}>
        <ChecklistLine line={checklist.date} hrefs={hrefs} />
      </p>
      {answers ? <AnswersNotice answers={answers} /> : null}
      {account ? (
        // Montée vide avec la liste du compte : elle dit ensuite chaque enregistrement réussi.
        <p role="status" className="sr-only">
          {account.announcement}
        </p>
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
                    {lineAnswers && line.check ? (
                      // Une seule rangée sous le texte : les réponses, puis le lien vers les travaux.
                      <div className={styles.checklistAnswerLine}>
                        <span id={answerLineId(line.check)}>
                          <ChecklistLine line={line} hrefs={hrefs} />
                        </span>
                        <LineAnswers check={line.check} answers={lineAnswers} />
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
