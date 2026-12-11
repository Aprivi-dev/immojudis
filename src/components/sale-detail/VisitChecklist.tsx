"use client";

import Link from "next/link";
import { useEffect } from "react";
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
import { Button } from "@/components/ui/primitives";
import type { AuctionSale } from "@/lib/types";
import {
  VISIT_CHECKLIST_INTRO,
  VISIT_CHECKLIST_TITLE,
  VISIT_GUIDE,
  visitChecklist,
  type VisitChecklistLine,
  type VisitChecklistTarget,
} from "@/lib/visit-checklist";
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
 * « Ma liste pour la visite » (étape « Démarches ») : rubriques repliées (`<details>` natifs) et
 * bouton d'impression. Ouverte à quiconque voit la fiche complète (compte connecté, annonce
 * exemple), sans rien enregistrer ; rien pour une vente passée, reportée ou annulée.
 */
export function VisitChecklist({
  sale,
  ceiling,
  dateBlocked = false,
  typeToConfirm,
  worksPanel,
}: {
  sale: AuctionSale;
  /** Le plafond de la vente, comme pour la liste des étapes ; `null` sans plafond. */
  ceiling: { href: string; term: string } | null;
  dateBlocked?: boolean;
  /** Le type de bien est à confirmer (`propertyTypeToConfirm`). */
  typeToConfirm: boolean;
  /** Le détail des travaux (`#works`) existe : données de la vente ouvertes. */
  worksPanel: boolean;
}) {
  // La liste démontée ne laisse pas sa désignation d'impression sur la page.
  useEffect(() => () => releasePrintList(VISIT_CHECKLIST_ID), []);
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
              {rubric.lines.map((line) => (
                <li key={line.text}>
                  <ChecklistLine line={line} hrefs={hrefs} />
                </li>
              ))}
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
