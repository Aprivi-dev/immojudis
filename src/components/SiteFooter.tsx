"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { BrandMark } from "@/components/BrandMark";
import { usePublicPathname } from "@/hooks/use-public-pathname";
import { publicLegalPublisher } from "@/lib/legal-documents";
import { SITE_INFO_LINKS, SITE_SECTIONS, WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";

/**
 * Groupe « Transparence » : qui nous sommes, le contact, la couverture des données et le journal
 * des nouveautés. Le guide, le simulateur, l'observatoire et les méthodes sont rangés dans leur
 * rubrique (`SITE_SECTIONS`).
 */
const TRANSPARENCY_LINKS = [
  ...SITE_INFO_LINKS,
  { href: "/couverture", label: "Couverture des données" },
  { href: "/nouveautes", label: "Nouveautés" },
] as const;

/** `prominent` : la fonction de rétractation, en tête de ligne, soulignée et à l'encre pleine. */
const LEGAL_LINKS: ReadonlyArray<{ href: string; label: string; prominent?: true }> = [
  { ...WITHDRAWAL_PAGE_LINK, prominent: true },
  { href: "/legal", label: "Mentions légales" },
  { href: "/conditions-generales", label: "Conditions générales" },
  { href: "/privacy", label: "Confidentialité" },
  { href: "/privacy#cookies", label: "Gérer les cookies" },
  { href: "/classement-des-annonces", label: "Classement des annonces" },
  { href: "/mes-droits", label: "Mes droits" },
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
  // Sur l'accueil, le pied de page ferme la page sur la frise peinte, liens par-dessus : fond et
  // couleurs claires dans `.site-footer-frieze` (`src/styles.css`). Rien ne suit la frise.
  const onFrieze = pathname === "/";

  return (
    <footer
      className={
        onFrieze
          ? "site-footer-frieze text-sm text-muted-foreground"
          : "mt-16 border-t border-border bg-card text-sm text-muted-foreground"
      }
    >
      {onFrieze ? frieze : null}
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <Link
              href="/"
              prefetch={false}
              className="inline-flex min-h-11 items-center gap-2 font-display text-xl font-semibold text-foreground"
            >
              <span aria-hidden className="inline-flex">
                <BrandMark className="size-7" />
              </span>
              <span>
                Immo<span className="text-gold-text">judis</span>
              </span>
            </Link>
            <p className="mt-1">Les enchères immobilières, en toute clarté.</p>
          </div>
          {/* Les rubriques de l'en-tête, avec toutes leurs pages. */}
          <nav
            aria-label="Navigation pied de page"
            className="grid grid-cols-1 gap-x-8 gap-y-4 min-[480px]:grid-cols-2 md:grid-cols-4"
          >
            {SITE_SECTIONS.map((section) => (
              <div key={section.id}>
                {/* Le titre nomme la liste : un lecteur d'écran annonce la rubrique de ses liens. */}
                <p id={`site-footer-${section.id}`} className="font-semibold text-foreground">
                  {section.label}
                </p>
                <ul aria-labelledby={`site-footer-${section.id}`}>
                  {section.links.map((link) => (
                    <li key={link.href}>
                      <Link
                        href={link.href}
                        prefetch={false}
                        className="inline-flex min-h-11 items-center hover:text-foreground hover:underline"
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
        <nav aria-label="Transparence" className="border-t border-border pt-5">
          <p className="mb-2 font-semibold text-foreground">Transparence</p>
          <ul className="flex flex-wrap gap-x-5">
            {TRANSPARENCY_LINKS.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  prefetch={false}
                  className="inline-flex min-h-11 items-center hover:text-foreground hover:underline"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
          <span>
            © {new Date().getFullYear()} {entityName}
          </span>
          <nav aria-label="Informations légales">
            <ul className="flex flex-wrap gap-x-5">
              {LEGAL_LINKS.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    prefetch={false}
                    className={
                      link.prominent
                        ? "inline-flex min-h-11 items-center font-semibold text-foreground underline underline-offset-4"
                        : "inline-flex min-h-11 items-center hover:text-foreground hover:underline"
                    }
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </div>
    </footer>
  );
}
