"use client";

import { createContext, useContext, useId, type MouseEvent, type ReactNode } from "react";
import layoutStyles from "./SaleDetailLayout.module.css";

/** `id` of the unlock card (SaleUnlockPanel): the one place of the page that says how to open the sale. */
export const UNLOCK_PANEL_ID = "debloquer";
/** `id` of the card's title, which takes the focus when a link leads to the card. */
export const UNLOCK_PANEL_TITLE_ID = "sale-unlock-title";

/**
 * La fiche d'une vente qu'un compte gratuit n'a pas débloquée : ses blocs fermés le disent en une
 * ligne (`ClosedForSale`). `linked` : la carte du déblocage propose une façon d'ouvrir la vente
 * (`saleUnlockOpening`) ; sinon la ligne ne renvoie nulle part. `null` (aucun fournisseur) : une
 * autre fiche.
 */
type ClosedForSaleState = { linked: boolean } | null;

const ClosedForSaleContext = createContext<ClosedForSaleState>(null);

export function ClosedForSaleProvider({
  value,
  children,
}: {
  value: ClosedForSaleState;
  children: ReactNode;
}) {
  return <ClosedForSaleContext.Provider value={value}>{children}</ClosedForSaleContext.Provider>;
}

/** La fiche est celle d'une vente fermée pour ce compte gratuit ; `null` ailleurs. */
export function useClosedForSale(): ClosedForSaleState {
  return useContext(ClosedForSaleContext);
}

/**
 * Moves to the unlock card and puts the focus on its title, which says what the card is about in
 * every state (some have no button). The card is at the top of the page, so the link works wherever
 * the page was scrolled to; the hash is left alone on purpose (an unknown hash makes the page fall
 * back to the first tab).
 */
function goToUnlockPanel(event: MouseEvent<HTMLAnchorElement>) {
  if (focusUnlockPanel()) event.preventDefault();
}

/** The same move for any link to `#debloquer` (mobile bar); false without the card. */
export function focusUnlockPanel(): boolean {
  const panel = document.getElementById(UNLOCK_PANEL_ID);
  if (!panel) return false;
  panel.scrollIntoView?.({ block: "start" });
  panel.querySelector<HTMLElement>(`#${UNLOCK_PANEL_TITLE_ID}`)?.focus({ preventScroll: true });
  return true;
}

/** Le début de la ligne, seul là où un lien ne peut pas figurer (titre repliable d'un bloc). */
export const CLOSED_FOR_SALE_TEXT = "Fermé pour cette vente.";

/**
 * La ligne d'un bloc que l'achat de la vente ouvrirait : « Fermé pour cette vente. Voir comment
 * l’ouvrir. », le lien menant à la carte du déblocage, seul endroit de la fiche qui dit comment
 * ouvrir la vente et à quel prix. Ni bouton, ni nombre, ni contenu grisé. Contenu en ligne : le bloc
 * le place dans son propre paragraphe. `describedBy` : l'`id` du titre du bloc, quand il en a un ;
 * le lien, répété de bloc en bloc, dit alors lequel il ouvre.
 */
export function ClosedForSale({ describedBy }: { describedBy?: string } = {}) {
  const linked = useClosedForSale()?.linked === true;
  return (
    <>
      {CLOSED_FOR_SALE_TEXT}
      {linked ? (
        <>
          {" "}
          <a
            href={`#${UNLOCK_PANEL_ID}`}
            onClick={goToUnlockPanel}
            aria-describedby={describedBy}
            className="font-semibold text-gold-text underline underline-offset-4"
          >
            Voir comment l’ouvrir
          </a>
          .
        </>
      ) : null}
    </>
  );
}

/** Un bloc entier fermé (travaux, statistiques du tribunal), dans la liste du dossier. */
export function ClosedForSaleBlock({ id, title }: { id: string; title: string }) {
  const titleId = useId();
  return (
    <section id={id} aria-label={title} className="border-t border-rule py-3.5 font-semibold">
      <h3 id={titleId} className={layoutStyles.foldTitle}>
        {title}
      </h3>
      <p className="text-note font-normal text-ink-soft">
        <ClosedForSale describedBy={titleId} />
      </p>
    </section>
  );
}
