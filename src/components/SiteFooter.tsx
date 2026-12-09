"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { BrandMark } from "@/components/BrandMark";
import { usePublicPathname } from "@/hooks/use-public-pathname";
import { publicLegalPublisher } from "@/lib/legal-documents";
import { OBSERVATORY_PATH } from "@/lib/observatory";

const MAIN_LINKS = [
  { href: "/sales", label: "Ventes" },
  { href: "/tribunaux", label: "Tribunaux" },
  { href: "/audiences-a-venir", label: "Audiences à venir" },
  { href: "/ventes-encheres-immobilieres", label: "Par département" },
  { href: "/avocats", label: "Avocats" },
  { href: "/ressources", label: "Ressources" },
  // En clair : `PREPARATION_PATH` (`auction-preparation.ts`) chargerait les articles dans le
  // JavaScript client de chaque page. `SiteFooter.test.tsx` vérifie que les deux sont égaux.
  { href: "/preparer-une-enchere", label: "Préparer une enchère" },
  { href: "/comment-ca-marche", label: "Comment ça marche" },
  { href: "/offres", label: "Offres" },
  { href: "/contact", label: "Contact" },
] as const;

/**
 * Groupe « Transparence » : qui nous sommes, le guide, le simulateur, les méthodes de calcul, la
 * couverture des données et le journal des nouveautés.
 */
const TRANSPARENCY_LINKS = [
  { href: "/a-propos", label: "À propos" },
  { href: "/ventes-immobilieres-judiciaires", label: "Guide des ventes judiciaires" },
  { href: "/simulateur-frais-encheres", label: "Simulateur de frais" },
  { href: OBSERVATORY_PATH, label: "Observatoire des enchères" },
  { href: "/methode-ecart-marche", label: "Méthode de l’écart avec le marché" },
  { href: "/methode-pepites", label: "Méthode Pépite" },
  { href: "/couverture", label: "Couverture des données" },
  { href: "/nouveautes", label: "Nouveautés" },
] as const;

const LEGAL_LINKS = [
  { href: "/legal", label: "Mentions légales" },
  { href: "/conditions-generales", label: "Conditions générales" },
  { href: "/privacy", label: "Confidentialité" },
  { href: "/privacy#cookies", label: "Gérer les cookies" },
  { href: "/classement-des-annonces", label: "Classement des annonces" },
  { href: "/mes-droits", label: "Mes droits" },
  { href: "/accessibilite", label: "Accessibilité : non évalué" },
] as const;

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
        <div className="flex flex-wrap items-start justify-between gap-6">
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
          <nav aria-label="Navigation pied de page">
            <ul className="flex flex-wrap gap-x-5">
              {MAIN_LINKS.map((link) => (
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
                    className="inline-flex min-h-11 items-center hover:text-foreground hover:underline"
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
