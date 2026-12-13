import * as DialogPrimitive from "@radix-ui/react-dialog";
import List from "lucide-react/dist/esm/icons/list.js";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Fenêtre de la carte sur mobile (`?map=true`, voir `useMobileMap`).
 *
 * La carte se crée à la première ouverture, puis reste montée (masquée) quand on referme : chaque
 * chargement de carte Mapbox est facturé, et le style et les tuiles se retéléchargent en 4G. Un
 * portail la rend dans un élément qui passe du support masqué à la fenêtre ouverte, sans jamais la
 * démonter. Masquée par `visibility: hidden` (et non `display: none`) : sa taille est celle de la
 * fenêtre, donc aucun redimensionnement ni changement de zone ne se déclenche.
 */
export function MobileMapDialog({
  open,
  desktop,
  onClose,
  shownCount,
  totalCount,
  children,
}: {
  open: boolean;
  /** Écran large : la carte est celle de la colonne de droite, jamais celle-ci. */
  desktop: boolean;
  onClose: () => void;
  /** Points dessinés, et points de la recherche qui pourraient l'être (titre de la fenêtre). */
  shownCount: number;
  totalCount: number;
  /** La carte, rendue une seule fois puis gardée. */
  children: ReactNode;
}) {
  const triggerRef = useRef<HTMLElement | null>(null);
  const [started, setStarted] = useState(false);
  // `desktop` vaut `false` jusqu'au montage : sans ce garde-fou, une adresse `?map=true` ouverte
  // sur ordinateur démarrerait d'abord la carte du mobile (second chargement Mapbox facturé).
  const [viewportKnown, setViewportKnown] = useState(false);
  useEffect(() => setViewportKnown(true), []);
  if (open && !desktop && viewportKnown && !started) setStarted(true);
  const keepMounted = started && !desktop;
  const [host] = useState<HTMLDivElement | null>(() => {
    if (typeof document === "undefined") return null;
    const element = document.createElement("div");
    element.className = "h-full";
    return element;
  });
  const holderRef = useRef<HTMLDivElement | null>(null);
  const hold = useCallback(
    (holder: HTMLDivElement | null) => {
      holderRef.current = holder;
      if (holder && host && !host.parentNode) holder.appendChild(host);
    },
    [host],
  );
  const show = useCallback(
    (slot: HTMLDivElement | null) => {
      // À la fermeture de la fenêtre, la carte retourne au support avant que la fenêtre disparaisse.
      if (host) (slot ?? holderRef.current)?.appendChild(host);
    },
    [host],
  );

  return (
    <>
      <DialogPrimitive.Root
        open={open && !desktop}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <DialogPrimitive.Portal>
          <DialogPrimitive.Content
            aria-describedby={undefined}
            onOpenAutoFocus={() => {
              triggerRef.current = document.activeElement as HTMLElement;
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              triggerRef.current?.focus();
            }}
            className="fixed inset-0 z-50 bg-surface-tint outline-none"
          >
            <DialogPrimitive.Title className="sr-only">Carte des annonces</DialogPrimitive.Title>
            <div className="absolute inset-x-0 top-0 z-10 flex h-14 items-center justify-between border-b border-brand-navy/10 bg-white/95 px-3 backdrop-blur">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-md border border-line-soft bg-white px-3 text-sm font-semibold text-brand-navy shadow-sm"
              >
                <List className="h-4 w-4" aria-hidden="true" />
                Liste
              </button>
              {/* Titre court : la phrase qui explique la limite est dans la légende de la carte. */}
              <span className="text-sm font-semibold text-ink-strong">
                {totalCount > shownCount
                  ? `${shownCount.toLocaleString("fr-FR")} sur ${totalCount.toLocaleString("fr-FR")} biens`
                  : `${shownCount.toLocaleString("fr-FR")} biens sur la carte`}
              </span>
            </div>
            <div ref={show} className="h-full pt-14" />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      {keepMounted && host ? (
        <>
          {createPortal(children, host)}
          <div
            ref={hold}
            className="pointer-events-none invisible fixed inset-x-0 bottom-0 top-14 -z-10"
          />
        </>
      ) : null}
    </>
  );
}
