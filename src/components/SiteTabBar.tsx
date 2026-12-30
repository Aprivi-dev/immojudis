"use client";

import Link from "next/link";
import { useAuth } from "@/hooks/use-auth";
import { usePublicPathname } from "@/hooks/use-public-pathname";
import { getAccountType } from "@/lib/account";
import {
  ariaCurrent,
  currentItem,
  isAdminPath,
  linkPrefetch,
  navigationAudience,
} from "@/lib/navigation";
import { siteTabs } from "@/lib/site-tabs";
import { cn } from "@/lib/utils";

/**
 * Pages qui ont déjà leur propre barre fixe en bas de l'écran : la fiche d'une vente
 * (`/sales/<id>` : `MobileActionBar` ou `SalePublicSignupBar`), l'annonce exemple
 * (`MobileActionBar`) et la fiche de démonstration (`/properties/<id>` : `StickyContactCard`).
 */
function hasOwnBottomBar(pathname: string): boolean {
  return (
    pathname.startsWith("/sales/") ||
    pathname === "/annonce-exemple" ||
    pathname.startsWith("/properties/")
  );
}

/** Pages sans barre d'onglets : l'administration et celles qui ont leur propre barre du bas. */
export function showsTabBar(pathname: string): boolean {
  return !isAdminPath(pathname) && !hasOwnBottomBar(pathname);
}

/**
 * Barre d'onglets du bas de l'écran, sous « lg » : quatre onglets selon le compte (`siteTabs`),
 * en texte seul (sans pictogramme : chaque octet compte, la barre est sur presque toutes les
 * pages), l'onglet courant marqué d'un trait. Sa hauteur (`--site-tab-bar-height`,
 * `src/styles.css`) est réservée en fin de page par le `padding-bottom` de `body`, et reprise par
 * les barres du bas qui passent au-dessus. Elle s'élève au-dessus du bandeau des cookies par une
 * transformation, comme les autres barres fixes (changer `bottom` après l'hydratation décalerait
 * la page). Les dialogues plein écran (menu, carte, filtres) la recouvrent.
 *
 * Tant que la session se lit, seul « Chercher », premier onglet de tous les comptes, est affiché ;
 * les trois autres places restent vides, et les onglets du compte s'y posent sans rien déplacer.
 */
export function SiteTabBar() {
  const pathname = usePublicPathname();
  const { user, profile, loading } = useAuth();
  if (!showsTabBar(pathname)) return null;
  const tabs = siteTabs(navigationAudience(Boolean(user), getAccountType(user, profile)));
  const shown = loading ? tabs.slice(0, 1) : tabs;
  const current = currentItem(pathname, shown, (tab) => tab.paths);
  return (
    <nav
      aria-label="Accès rapide"
      data-site-tab-bar
      style={{ transform: "translateY(calc(var(--cookie-banner-height, 0px) * -1))" }}
      className="fixed inset-x-0 bottom-0 z-40 h-[var(--site-tab-bar-height)] border-t border-border bg-white/95 pb-[env(safe-area-inset-bottom,0px)] text-foreground backdrop-blur supports-[backdrop-filter]:bg-white/90 lg:hidden"
    >
      <ul className="mx-auto grid h-full max-w-lg grid-cols-4">
        {shown.map((tab) => {
          const active = tab === current;
          return (
            <li key={tab.id}>
              <Link
                href={tab.href}
                prefetch={linkPrefetch(tab.href)}
                aria-current={ariaCurrent(pathname, tab.href, active)}
                className={cn(
                  "relative flex h-full min-h-11 items-center justify-center px-1 text-center text-sm leading-tight font-semibold transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold-soft",
                  active ? "text-gold-text" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {active ? (
                  <span
                    aria-hidden
                    className="absolute inset-x-5 top-0 h-0.5 rounded-full bg-gold-text"
                  />
                ) : null}
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
