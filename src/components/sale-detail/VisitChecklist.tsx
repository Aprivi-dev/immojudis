"use client";

import Link from "next/link";
import { printList, printListStyle } from "@/components/sale-detail/print-list";
import { SALE_DETAIL_PIECES_HREF } from "@/components/sale-detail/sale-detail-anchors";
import { Button } from "@/components/ui/primitives";
import { trackProductEvent } from "@/lib/product-events";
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

/** L'ancre de la liste, déclarée dans les démarches (`sale-detail-anchors.ts`). */
export const VISIT_CHECKLIST_ID = "liste-visite";

/** La vente dont l'ouverture de la liste a déjà été mesurée. */
let reportedSaleId: string | null = null;

/**
 * `visit_checklist_opened`, une fois par vente affichée : au premier dépliage d'une rubrique ou au
 * clic sur le lien de la ligne visite de « Préparer mon audience ».
 */
export function reportVisitChecklistOpened(saleId: string) {
  if (reportedSaleId === saleId) return;
  reportedSaleId = saleId;
  trackProductEvent("visit_checklist_opened");
}

function ChecklistLine({
  line,
  hrefs,
}: {
  line: VisitChecklistLine;
  hrefs: Record<VisitChecklistTarget, string>;
}) {
  return line.target ? (
    <a href={hrefs[line.target]} className={styles.checklistLink}>
      {line.text}
    </a>
  ) : (
    line.text
  );
}

/**
 * « Ma liste pour la visite » (étape « Démarches ») : rubriques repliées (`<details>` natifs) et
 * bouton d'impression. Ouverte à tous, sans rien enregistrer ; rien pour une vente passée, reportée
 * ou annulée.
 */
export function VisitChecklist({
  sale,
  ceiling,
  dateBlocked = false,
  typeBlocked = false,
}: {
  sale: AuctionSale;
  /** Le plafond de la vente, comme pour la liste des étapes ; `null` sans plafond. */
  ceiling: { href: string; term: string } | null;
  dateBlocked?: boolean;
  typeBlocked?: boolean;
}) {
  const checklist = visitChecklist({
    sale,
    ceilingTerm: ceiling?.term ?? null,
    dateBlocked,
    typeBlocked,
  });
  if (!checklist) return null;
  const hrefs: Record<VisitChecklistTarget, string> = {
    visit: "#rendez-vous",
    pieces: SALE_DETAIL_PIECES_HREF,
    works: "#works",
    ceiling: ceiling?.href ?? "#calculation",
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
              if (event.currentTarget.open) reportVisitChecklistOpened(sale.id);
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
