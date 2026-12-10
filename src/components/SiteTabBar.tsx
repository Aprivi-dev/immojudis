"use client";

import Link from "next/link";
import { useAuth } from "@/hooks/use-auth";
import { usePublicPathname } from "@/hooks/use-public-pathname";
import { getAccountType } from "@/lib/account";
import { currentItem, linkPrefetch, navigationAudience } from "@/lib/navigation";
import { siteTabs } from "@/lib/site-tabs";
import { cn } from "@/lib/utils";

/**
 * Pages sans barre d'onglets : l'administration (sa propre barre latérale) et les fiches d'une
 * vente (`/sales/<id>`, l'annonce exemple, la fiche de démonstration `/properties/<id>`), qui ont
 * déjà leurs propres barres fixes en bas de l'écran. Le catalogue (`/sales`, `/sales/`) en a une.
 */
export function showsTabBar(pathname: string): boolean {
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return false;
  if (pathname === "/annonce-exemple" || pathname.startsWith("/properties/")) return false;
  return !(pathname.startsWith("/sales/") && pathname !== "/sales/");
}

/**
 * Barre d'onglets du bas de l'écran, sous « lg » : quatre onglets selon le compte (`siteTabs`),
 * en texte seul (sans pictogramme : chaque octet compte, la barre est sur presque toutes les
 * pages), l'onglet courant marqué d'un trait. Sa hauteur (`--site-tab-bar-height`, `src/styles.css`) est réservée en
 * fin de page par l'espace qui la précède, et reprise par les barres du bas qui passent au-dessus.
 * Elle s'élève au-dessus du bandeau des cookies par une transformation, comme les autres barres
 * fixes (changer `bottom` après l'hydratation décalerait la page). Les dialogues plein écran
 * (menu, carte, filtres) la recouvrent.
 */
export function SiteTabBar() {
  const pathname = usePublicPathname();
  const { user, profile, loading } = useAuth();
  if (!showsTabBar(pathname)) return null;
  const tabs = siteTabs(
    navigationAudience(!loading && Boolean(user), getAccountType(user, profile)),
  );
  const current = currentItem(pathname, tabs, (tab) => tab.paths);
  return (
    <>
      <div aria-hidden className="h-[var(--site-tab-bar-height)] lg:hidden" />
      <nav
        aria-label="Onglets"
        data-site-tab-bar
        style={{ transform: "translateY(calc(var(--cookie-banner-height, 0px) * -1))" }}
        className="fixed inset-x-0 bottom-0 z-40 h-[var(--site-tab-bar-height)] border-t border-border bg-white/95 pb-[env(safe-area-inset-bottom,0px)] text-foreground backdrop-blur supports-[backdrop-filter]:bg-white/90 lg:hidden"
      >
        <ul className="mx-auto grid h-full max-w-lg grid-cols-4">
          {tabs.map((tab) => {
            const active = tab === current;
            return (
              <li key={tab.id}>
                <Link
                  href={tab.href}
                  prefetch={linkPrefetch(tab.href)}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative flex h-full min-h-11 items-center justify-center px-1 text-center text-sm leading-tight font-semibold transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold-soft",
                    active ? "text-gold-text" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {active ? (
                    <span
                      aria-hidden
                      className="absolute inset-x-5 top-0 h-0.5 rounded-full bg-gold"
                    />
                  ) : null}
                  {tab.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
