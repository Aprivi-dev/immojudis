"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import FileText from "lucide-react/dist/esm/icons/file-text.js";
import Info from "lucide-react/dist/esm/icons/info.js";
import { escapeBelongsToAnotherLayer } from "@/lib/escape-layer";
import { isWellInformedSale } from "@/lib/listing-completeness-ranking";
import type { AuctionSale } from "@/lib/types";
import {
  WELL_INFORMED_BADGE_LABEL,
  WELL_INFORMED_BADGE_LINK_LABEL,
  WELL_INFORMED_BADGE_NOTE,
  WELL_INFORMED_BADGE_PAGE,
} from "./well-informed-copy";

/**
 * Pastille des cartes de résultats : l'annonce est dans le palier haut du classement par
 * complétude (voir `listing-completeness-ranking.ts`). Le libellé est visible, la réserve « ni
 * vérification ni garantie » s'ouvre au toucher et au clavier (voir `WellInformedBadgeInfo`).
 * Rien n'est affiché pour les autres annonces.
 */
export function WellInformedBadge({ sale }: { sale: Pick<AuctionSale, "completeness_tier"> }) {
  if (!isWellInformedSale(sale)) return null;
  return <WellInformedBadgeInfo />;
}

/**
 * Pastille « Annonce bien renseignée » et sa note. Le libellé est visible et porté par la
 * pastille ; l'icône est décorative. La réserve (ni vérification ni garantie) s'ouvre au toucher
 * comme au clavier avec le bouton « i » : la note apparaît sous la pastille, avec un lien vers la
 * page du classement. Fermeture avec Échap (sauf si un dialogue ouvert par-dessus l'a déjà pris)
 * ou en rappuyant sur le bouton.
 */
function WellInformedBadgeInfo() {
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // Un dialogue ouvert par-dessus garde son Échap : la note ne se ferme pas avec lui.
      if (event.key !== "Escape" || escapeBelongsToAnotherLayer(event, trigger.current)) return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <>
      <span className="inline-flex items-center gap-1.5 rounded-full border border-gold/40 bg-gold/10 py-1 pl-2.5 pr-1.5 text-xs font-semibold text-gold-text">
        <FileText className="h-4 w-4" aria-hidden />
        <span>{WELL_INFORMED_BADGE_LABEL}</span>
        <button
          ref={trigger}
          type="button"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={`À propos du repère « ${WELL_INFORMED_BADGE_LABEL} »`}
          onClick={() => setOpen((current) => !current)}
          className="relative z-20 inline-flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-gold/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft after:absolute after:-inset-3 after:content-['']"
        >
          <Info className="h-4 w-4" aria-hidden />
        </button>
      </span>
      {open ? (
        <span
          id={id}
          role="note"
          className="relative z-20 block w-full rounded-lg border border-line-soft bg-surface-muted p-3 text-xs leading-relaxed text-foreground"
        >
          {WELL_INFORMED_BADGE_NOTE}{" "}
          <Link
            href={WELL_INFORMED_BADGE_PAGE}
            className="inline-flex min-h-11 items-center font-semibold text-gold-text underline underline-offset-4"
          >
            {WELL_INFORMED_BADGE_LINK_LABEL}
          </Link>
        </span>
      ) : null}
    </>
  );
}
