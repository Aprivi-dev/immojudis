"use client";

import { usePublicPathname } from "@/hooks/use-public-pathname";
import { SiteHeader } from "@/components/SiteHeader";
import { isAdminPath } from "@/lib/navigation";

/**
 * En-tête commun du site. La console d'administration apporte sa propre barre latérale ; le
 * catalogue (/sales) pose lui-même l'en-tête, qui y défile avec la page (`SearchPage`).
 */
export function Navbar() {
  return showsNavbar(usePublicPathname()) ? <SiteHeader /> : null;
}

/**
 * Faux quand la page apporte sa propre barre (administration, catalogue). Partagé avec l'en-tête de
 * secours (`providers.tsx`).
 */
export function showsNavbar(pathname: string): boolean {
  const isSalesListing = pathname === "/sales" || pathname === "/sales/";
  return !isAdminPath(pathname) && !isSalesListing;
}
