import {
  OFFERS_SECTION,
  PREPARATION_SECTION,
  SEARCH_SECTION,
  personalTab,
  sectionPaths,
  type NavigationAudience,
  type SiteSection,
  type SiteTab,
} from "@/lib/navigation";

/**
 * Onglets de la barre mobile (`SiteTabBar`). À part de `navigation.ts`, qui est dans le JavaScript
 * initial de chaque page : ce module n'est chargé qu'avec la barre.
 */

function sectionTab(section: SiteSection): SiteTab {
  return {
    id: section.id,
    href: section.links[0].href,
    label: section.tabLabel,
    paths: sectionPaths(section),
  };
}

const ACCOUNT_TAB: SiteTab = { id: "compte", href: "/compte", label: "Compte", paths: ["/compte"] };

/** Les quatre onglets de la barre mobile, selon le compte. */
export function siteTabs(audience: NavigationAudience): SiteTab[] {
  if (audience === "visitor") {
    return [
      sectionTab(SEARCH_SECTION),
      sectionTab(PREPARATION_SECTION),
      sectionTab(OFFERS_SECTION),
      { id: "connexion", href: "/login", label: "Connexion", paths: ["/login"] },
    ];
  }
  if (audience === "professional") {
    return [
      sectionTab(SEARCH_SECTION),
      personalTab(audience),
      { id: "annuaire", href: "/avocats", label: "Annuaire", paths: ["/avocats"] },
      ACCOUNT_TAB,
    ];
  }
  return [
    sectionTab(SEARCH_SECTION),
    personalTab(audience),
    sectionTab(PREPARATION_SECTION),
    ACCOUNT_TAB,
  ];
}
