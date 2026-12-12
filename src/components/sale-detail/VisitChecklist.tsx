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
import { Button } from "@/components/ui/primitives";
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
import { VISIT_CHECKLIST_TITLE } from "@/lib/visit-checks";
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
 */
export function VisitChecklist({
  sale,
  ceiling,
  dateBlocked = false,
  typeToConfirm,
  worksPanel,
  worksBreakdown = [],
  onWorksPostAdd,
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
                return (
                  <li key={line.text}>
                    <ChecklistLine line={line} hrefs={hrefs} />
                    {works ? (
                      <>
                        <button
                          type="button"
                          className={styles.checklistAction}
                          aria-label={`${VISIT_WORKS_ADD_LABEL} : ${visitWorksPostName(works)}`}
                          onClick={() => addWorksPost(line.text, works)}
                        >
                          {VISIT_WORKS_ADD_LABEL}
                        </button>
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
