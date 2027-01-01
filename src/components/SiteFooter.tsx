"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { BrandMark } from "@/components/BrandMark";
import { usePublicPathname } from "@/hooks/use-public-pathname";
import { publicLegalPublisher } from "@/lib/legal-documents";
import {
  OFFERS_SECTION,
  SITE_INFO_LINKS,
  SITE_LEGAL_LINKS,
  SITE_SECTIONS,
  WITHDRAWAL_PAGE_LINK,
  type SiteLink,
} from "@/lib/navigation";
import { cn } from "@/lib/utils";

/** Les offres et les pages sur le site lui-même : la dernière colonne, après les rubriques. */
const SITE_PAGES: {
  readonly id: string;
  readonly label: string;
  readonly links: readonly SiteLink[];
} = {
  id: "immojudis",
  label: "Immojudis",
  links: [
    ...OFFERS_SECTION.links,
    ...SITE_INFO_LINKS,
    { href: "/couverture", label: "Couverture des données" },
    { href: "/nouveautes", label: "Nouveautés" },
  ],
};

const FOOTER_COLUMNS = [...SITE_SECTIONS.filter(({ id }) => id !== OFFERS_SECTION.id), SITE_PAGES];

const LEGAL_LINKS: readonly SiteLink[] = [
  ...SITE_LEGAL_LINKS,
  { href: "/privacy#cookies", label: "Gérer les cookies" },
  { href: "/accessibilite", label: "Accessibilité : non évalué" },
];

/** Console pages bring their own shell and must not show the public footer. */
export function showsSiteFooter(pathname: string | null): boolean {
  return !(pathname === "/admin" || pathname?.startsWith("/admin/"));
}

/**
 * `saleTypes` : le groupe « Ventes par type » (`SiteFooterSaleTypes`), composant serveur que le
 * layout passe ici déjà rendu. Écrit dans ce composant client, il pesait sur le JavaScript
 * initial de chaque page (budgets de `scripts/check-build-budgets.mjs`).
 * `frieze` : le fond peint du pied de page de l'accueil (`SiteFooterFrieze`), passé de la même
 * façon et pour la même raison ; il n'est posé que sur l'accueil.
 */
export function SiteFooter({ saleTypes, frieze }: { saleTypes: ReactNode; frieze: ReactNode }) {
  const pathname = usePublicPathname();
  if (!showsSiteFooter(pathname)) return null;
  const entityName = publicLegalPublisher().entityName ?? "Immojudis";
  // Fond bordeaux et couleurs claires : `.site-footer` (`src/styles.css`). Sur l'accueil, la frise
  // peinte passe derrière les liens ; ailleurs, la moulure dorée ferme la page.
  const onFrieze = pathname === "/";

  return (
    <footer
      className={`site-footer text-sm text-muted-foreground ${onFrieze ? "site-footer-frieze" : "mt-16"}`}
    >
      {onFrieze ? frieze : <div className="site-footer-moulding" aria-hidden />}
      <div className="mx-auto flex max-w-[90rem] flex-col gap-6 px-(--page-gutter) py-10 lg:py-12">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
          <Link
            href="/"
            prefetch={false}
            className="inline-flex min-h-11 items-center gap-2 font-display text-xl font-semibold text-foreground lg:min-h-0"
          >
            <span aria-hidden className="inline-flex">
              <BrandMark className="size-7" />
            </span>
            <span>
              Immo<span className="text-gold-text">judis</span>
            </span>
          </Link>
          <nav
            aria-label="Navigation pied de page"
            className="grid grid-cols-1 gap-x-12 gap-y-4 min-[480px]:grid-cols-2 md:grid-cols-4"
          >
            {FOOTER_COLUMNS.map((column) => (
              <div key={column.id}>
                {/* Le titre nomme la liste : un lecteur d'écran annonce la rubrique de ses liens. */}
                <p id={`site-footer-${column.id}`} className="font-semibold text-foreground">
                  {column.label}
                </p>
                <ul aria-labelledby={`site-footer-${column.id}`}>
                  {column.links.map((link) => (
                    <li key={link.href}>
                      <Link
                        href={link.href}
                        prefetch={false}
                        className="inline-flex min-h-11 items-center hover:text-foreground hover:underline lg:min-h-8"
                      >
                        {link.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        {saleTypes}
        <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-t border-border pt-5">
          <nav aria-label="Informations légales">
            <ul className="flex flex-wrap gap-x-5">
              {LEGAL_LINKS.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    prefetch={false}
                    className={cn(
                      "inline-flex min-h-11 items-center lg:min-h-8",
                      // La fonction de rétractation reste repérable parmi les autres liens.
                      link.href === WITHDRAWAL_PAGE_LINK.href
                        ? "font-semibold text-foreground underline underline-offset-4"
                        : "hover:text-foreground hover:underline",
                    )}
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          {/* Page préparée avant le 1er janvier, lue après : l'année servie reste, sans recréer toute la page. */}
          <span suppressHydrationWarning>
            © {new Date().getFullYear()} {entityName}
          </span>
        </div>
      </div>
    </footer>
  );
}
