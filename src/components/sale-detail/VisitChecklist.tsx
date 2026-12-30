"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode, type Ref } from "react";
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
import { Fold } from "@/components/sale-detail/SaleDetailLayout";
import { reportVisitChecklistOpened } from "@/components/sale-detail/visit-checklist-event";
import { requestWorksBreakdownOpen } from "@/components/sale-detail/works-breakdown-open";
import { trackProductEvent } from "@/lib/product-events";
import type { AuctionSale } from "@/lib/types";
import {
  VISIT_CHECKLIST_INTRO,
  VISIT_GUIDE,
  VISIT_WORKS_ADD_LABEL,
  VISIT_WORKS_OPEN_LABEL,
  visitChecklist,
  visitWorksMessage,
  visitWorksPostName,
  type VisitChecklistLine,
  type VisitChecklistTarget,
} from "@/lib/visit-checklist";
import { VISIT_CHECKLIST_TITLE, type VisitCheckKey } from "@/lib/visit-checks";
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

/** L'élément qui porte le texte d'une ligne qui porte une clé : il nomme les réponses de la ligne. */
const answerLineId = (key: VisitCheckKey) => `liste-visite-${key}`;

/**
 * Le retour du dernier clic sur « Ajouter au détail des travaux », affiché sous la ligne cliquée
 * (`line`, le texte de la ligne). `click` numérote les clics : un même retour est réécrit, donc
 * annoncé de nouveau.
 */
type WorksFeedback = { line: string; outcome: WorksBreakdownAddition["outcome"]; click: number };

/**
 * « Ma liste pour la visite », repliée dans la partie « Démarches » : rubriques repliées (`<details>` natifs) et
 * bouton d'impression. Ouverte à quiconque voit la fiche complète (compte connecté, annonce
 * exemple) ; rien pour une vente passée, reportée ou annulée. Quand le détail des travaux existe,
 * les lignes du bien qui portent un poste l'y ajoutent, vide : le total et le budget ne changent pas.
 * Pour un compte connecté, `VisitChecklistForAccount` y pose ses réponses (`account`).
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
  /** Le compte connecté (`VisitChecklistForAccount`) ; `null` : la liste de tous. */
  account?: {
    /** Au-dessus des rubriques : ce que le compte peut faire de ses réponses. */
    notice: ReactNode;
    /**
     * Les réponses à une ligne qui porte une clé, à côté de son texte (`textId`, qui les nomme) ;
     * absent : aucune réponse par ligne.
     */
    lineAnswers?: (check: VisitCheckKey, textId: string) => ReactNode;
    /** La ligne de la liste : elle reçoit le focus quand ce qui l'avait disparaît. */
    titleRef: Ref<HTMLElement>;
  } | null;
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
  const lineAnswers = account?.lineAnswers;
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
    <Fold
      id={VISIT_CHECKLIST_ID}
      title={VISIT_CHECKLIST_TITLE}
      summary={checklist.rubrics.map((rubric) => rubric.title).join(" · ")}
      summaryRef={account?.titleRef}
    >
      <style>{printListStyle(VISIT_CHECKLIST_ID)}</style>
      <div className={styles.card}>
        <button
          type="button"
          className="text-action justify-self-start print:hidden"
          onClick={() => printList(VISIT_CHECKLIST_ID)}
        >
          Imprimer la liste
        </button>
        <p className={styles.muted}>{VISIT_CHECKLIST_INTRO}</p>
        <p className={styles.checklistDate}>
          <ChecklistLine line={checklist.date} hrefs={hrefs} />
        </p>
        {account?.notice}
        <div className={styles.checklistRubrics}>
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
              <summary className="ruled-link">{rubric.title}</summary>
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
                          {lineAnswers?.(line.check, answerLineId(line.check))}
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
                          <p
                            role="status"
                            className={`${styles.muted} pb-2 empty:pb-0 print:hidden`}
                          >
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
      </div>
    </Fold>
  );
}
