import type { ComponentProps, ReactNode } from "react";
import { keepPunctuation } from "@/lib/format/typography";
import { cn } from "@/lib/utils";

/** Un titre long prend une taille au-dessous : il tient alors en quatre lignes sur un écran large. */
const LONG_TITLE = 60;

/** Titre de page (h1) des pages autres que l'accueil : une seule échelle sur tout le site. */
export function PageTitle({
  children,
  className,
  ...props
}: Omit<ComponentProps<"h1">, "children"> & { children: string }) {
  return (
    <h1
      className={cn(
        "title-page",
        children.length > LONG_TITLE && "text-[clamp(36px,4.5vw,72px)] leading-none",
        className,
      )}
      {...props}
    >
      {keepPunctuation(children)}
    </h1>
  );
}

type PageHeaderProps = {
  /** Fil d'Ariane, au-dessus du titre. */
  breadcrumb?: ReactNode;
  title: string;
  description?: ReactNode;
  /** Auteur, dates, durée de lecture. */
  meta?: ReactNode;
  actions?: ReactNode;
};

/** En-tête d'une page : le titre à gauche ; présentation, date et actions à droite. */
export function PageHeader({ breadcrumb, title, description, meta, actions }: PageHeaderProps) {
  return (
    <header className="px-(--page-gutter) pt-4 pb-12 lg:pt-8 lg:pb-18">
      {breadcrumb}
      <div className="mt-5 grid items-end gap-x-24 gap-y-8 lg:mt-9 lg:grid-cols-[minmax(0,1fr)_26rem]">
        <PageTitle>{title}</PageTitle>
        <div>
          {description ? (
            <div className="text-lg leading-relaxed text-pretty">
              {typeof description === "string" ? keepPunctuation(description) : description}
            </div>
          ) : null}
          {meta ? <p className="mt-6 text-note text-ink-soft">{meta}</p> : null}
          {actions ? <div className="mt-6 flex flex-wrap gap-3">{actions}</div> : null}
        </div>
      </div>
    </header>
  );
}

/**
 * Mise en page des pages de l'espace personnel et des formulaires. L'en-tête du site réserve déjà sa
 * hauteur : aucun décalage supérieur codé en dur.
 */
export function PageShell({ children, ...header }: PageHeaderProps & { children: ReactNode }) {
  return (
    <main id="contenu">
      <PageHeader {...header} />
      <div className="px-(--page-gutter) pb-20 lg:pb-28">{children}</div>
    </main>
  );
}
