import type { ComponentProps, ReactNode } from "react";
import { keepPunctuation } from "@/lib/format/typography";
import { cn } from "@/lib/utils";

/** Titre de page (h1) des pages autres que l'accueil : une seule échelle sur tout le site. */
export function PageTitle({
  children,
  className,
  ...props
}: Omit<ComponentProps<"h1">, "children"> & { children: string }) {
  return (
    <h1 className={cn("title-page", className)} {...props}>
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

/** En-tête d'une page : le titre, sa présentation juste dessous, les actions en face. */
export function PageHeader({ breadcrumb, title, description, meta, actions }: PageHeaderProps) {
  return (
    <header className="px-(--page-gutter) pt-4 pb-8 lg:pt-6 lg:pb-10">
      {breadcrumb}
      <div className="mt-4 flex flex-wrap items-end justify-between gap-x-16 gap-y-6 lg:mt-6">
        <div className="max-w-[46rem]">
          <PageTitle>{title}</PageTitle>
          {description ? (
            <div className="mt-4 text-base leading-relaxed text-pretty">
              {typeof description === "string" ? keepPunctuation(description) : description}
            </div>
          ) : null}
          {meta ? <p className="mt-3 text-note text-ink-soft">{meta}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-3">{actions}</div> : null}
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
