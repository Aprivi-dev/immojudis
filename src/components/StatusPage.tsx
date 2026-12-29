import type { AriaRole, ReactNode } from "react";
import { PageTitle } from "@/components/PageShell";
import { PropertyIllustration } from "@/components/PropertyIllustration";

/**
 * Gabarit commun des pages d'état : page introuvable, erreur, lien expiré ou retiré. Le message à
 * gauche ; à droite, sur l'écran noir, un terrain vide en points. La page d'erreur globale
 * (`global-error.tsx`), privée de feuille de style, en reprend les textes en styles en ligne.
 */
export function StatusPage({
  note,
  title,
  description,
  actions,
  role,
  children,
}: {
  /** Ce qui s'est passé, en deux ou trois mots, sous le titre. */
  note: string;
  title: string;
  description: ReactNode;
  /** Boutons et liens, du principal au secondaire. */
  actions?: ReactNode;
  /** `alert` pour une erreur annoncée dès l'affichage. */
  role?: AriaRole;
  children?: ReactNode;
}) {
  return (
    <main id="contenu" data-flush-footer>
      <div data-under-header className="grid lg:min-h-svh lg:grid-cols-[1.35fr_1fr]">
        <div
          role={role}
          className="flex flex-col justify-center px-(--page-gutter) pt-36 pb-16 lg:py-36"
        >
          <PageTitle>{title}</PageTitle>
          <div className="mt-8 max-w-xl lg:mt-10">
            <p className="font-semibold text-gold-text">{note}</p>
            <p className="mt-3 text-lg leading-relaxed text-pretty">{description}</p>
            {children}
            {actions ? <div className="mt-8 flex flex-wrap gap-3">{actions}</div> : null}
          </div>
        </div>
        <div
          aria-hidden
          className="halftone flex items-end justify-center px-(--page-gutter) pt-14 pb-10 lg:pt-36 lg:pb-24"
        >
          <PropertyIllustration kind="land" className="h-auto w-full max-w-72 lg:max-w-xl" />
        </div>
      </div>
    </main>
  );
}
