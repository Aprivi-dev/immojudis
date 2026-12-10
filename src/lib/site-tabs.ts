import {
  ACCOUNT_PAGE_LINK,
  LAWYERS_LINK,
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

const ACCOUNT_TAB: SiteTab = {
  id: "compte",
  href: ACCOUNT_PAGE_LINK.href,
  label: "Compte",
  paths: [ACCOUNT_PAGE_LINK.href],
};

const LAWYERS_TAB: SiteTab = {
  id: "annuaire",
  href: LAWYERS_LINK.href,
  label: "Annuaire",
  paths: [LAWYERS_LINK.href],
};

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
    return [sectionTab(SEARCH_SECTION), personalTab(audience), LAWYERS_TAB, ACCOUNT_TAB];
  }
  return [
    sectionTab(SEARCH_SECTION),
    personalTab(audience),
    sectionTab(PREPARATION_SECTION),
    ACCOUNT_TAB,
  ];
}
