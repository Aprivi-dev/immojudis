import type { MetadataRoute } from "next";
import { indexableDepartments } from "@/lib/department-indexing.server";
import { DEPARTMENT_PAGES_PATH } from "@/lib/department-pages";
import { tryLoadDepartmentCatalogue } from "@/lib/department-pages.server";
import {
  isPublicAdjudicationPricesEnabled,
  PUBLIC_ADJUDICATION_PRICES_PATH,
} from "@/lib/public-adjudication-prices";
import { loadListingPageDates } from "@/lib/listing-page-dates.server";
import { loadPublicTribunalActivity } from "@/lib/public-tribunal-activity.server";
import { PREPARATION_PATH } from "@/lib/auction-preparation";
import { GUIDE_LAST_UPDATED } from "@/lib/guide-dates";
import { OBSERVATORY_EDITION, OBSERVATORY_PATH } from "@/lib/observatory";
import { CONTENT_PAGES } from "@/lib/page-content";
import { newestResourceDate } from "@/lib/resource-articles";
import { loadIndexableSaleLandingPaths } from "@/lib/sale-landing-pages.server";
import { siteOrigin } from "@/lib/site-url";
import { loadTribunalAndHearingPages } from "@/lib/sitemap-tribunal-hearing-pages.server";

// `/sitemap.xml` lists the static pages only. The articles have `/ressources/sitemap.xml`
// (app/ressources/sitemap.ts) and the sales `/sales/sitemap/0.xml`, `1.xml`… (app/sales/sitemap.ts);
// robots.txt lists the three. Served from the cache and rebuilt at most every hour (the data it
// reads is itself cached for an hour): a request no longer pays the 3.5 s of the full reading. Next.js
// wants a literal here; it must stay equal to PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS (a test
// checks it). When the database cannot be read, see `sitemap()` below: the reading of the courts
// throws in production, and the departments with a history stay listed.
export const revalidate = 3600;

// The departments are read in full when the data cache is empty (up to 100 database calls): same
// duration as the department pages (DEPARTMENT_PAGES_MAX_DURATION_SECONDS, a test checks it).
export const maxDuration = 60;

/**
 * Last real content change of each static page (not "now": a date that moves on
 * every request teaches crawlers to ignore it). Update the date when the page's
 * content changes materially.
 *
 * Every path must answer 200 itself: the test of this file checks that none of them is the
 * source of a redirect of `next.config.ts` (the offers page lives at `/offres`).
 */
const PUBLIC_ROUTES = [
  ["", "2026-10-28"],
  // Dated below, by the last change of the sales they list.
  ["/sales", null],
  [DEPARTMENT_PAGES_PATH, null],
  ["/avocats", "2026-10-08"],
  ["/offres", "2026-10-28"],
  ["/comment-ca-marche", "2026-10-13"],
  [PREPARATION_PATH, "2026-12-09"],
  ["/ressources", newestResourceDate()], // the index lists every article
  ["/tribunaux", null], // dated below, like /sales
  ["/annonce-exemple", "2026-10-28"],
  ["/ventes-immobilieres-judiciaires", GUIDE_LAST_UPDATED], // same date as the guide page
  ["/simulateur-frais-encheres", "2026-10-13"],
  [OBSERVATORY_PATH, OBSERVATORY_EDITION.date],
  [PUBLIC_ADJUDICATION_PRICES_PATH, null], // listed only while PUBLIC_ADJUDICATION_PRICES_ENABLED is "true"
  ["/a-propos", "2026-10-26"],
  ["/contact", "2026-10-08"],
  ["/classement-des-annonces", "2026-10-26"],
  ["/methode-ecart-marche", "2026-10-15"],
  ["/methode-pepites", "2026-10-28"],
  ["/legal", "2026-10-26"],
  ["/conditions-generales", "2026-10-26"],
  ["/privacy", "2026-10-21"],
  ["/accessibilite", "2026-12-23"],
  ["/renoncer-au-contrat", "2026-12-21"],
  // Pages of `src/content/pages/`: path and date of their JSON file.
  ...CONTENT_PAGES.map((page) => [page.path, page.updatedAt] as const),
] as const;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = siteOrigin();

  // `loadPublicTribunalActivity` reports an unavailable database as an error result, and
  // `/tribunaux` then stays listed (only a successful read that finds no court removes it).
  // Without the catalogue, the department pages that do not depend on it stay listed: an outage must
  // not remove them.
  // The readings are independent: they run together (`loadIndexableSaleLandingPaths` does not throw;
  // `loadTribunalAndHearingPages` throws in production rather than list only some of the courts; an
  // unreadable date leaves its page undated).
  const [tribunals, departments, tribunalAndHearingPages, saleLandingPaths, dates] =
    await Promise.all([
      loadPublicTribunalActivity(),
      tryLoadDepartmentCatalogue(),
      loadTribunalAndHearingPages(),
      loadIndexableSaleLandingPaths(),
      loadListingPageDates(),
    ]);
  const indexable = indexableDepartments(
    departments.status === "ok" ? departments.catalogue : null,
  );

  const entry = (path: string, lastModified?: string | null) => ({
    url: `${origin}${path}`,
    ...(lastModified ? { lastModified } : {}),
  });
  const listingDates = new Map<string, string | undefined>([
    ["/sales", dates.of({ kind: "catalogue" })],
    [DEPARTMENT_PAGES_PATH, dates.newest("department")],
    ["/tribunaux", dates.newest("tribunal")],
  ]);

  const pages = PUBLIC_ROUTES
    // The courts page has nothing to list (and is not indexed) while no court is listed.
    // A read error is not "no court": the page stays in the sitemap.
    .filter(
      ([path]) =>
        path !== "/tribunaux" || tribunals.status === "error" || tribunals.items.length > 0,
    )
    .filter(
      ([path]) => path !== PUBLIC_ADJUDICATION_PRICES_PATH || isPublicAdjudicationPricesEnabled(),
    )
    .map(([path, lastModified]) => entry(path, lastModified ?? listingDates.get(path)));

  return [
    ...pages,
    // Same rule as their robots tag (`isDepartmentPageIndexable`). `lastModified` is the day the list
    // changed, never the day its figures were rebuilt.
    ...indexable.map(({ path, code }) => entry(path, dates.of({ kind: "department", key: code }))),
    // Pages des tribunaux et page des audiences : mêmes règles que leur balise robots, même règle de date.
    ...tribunalAndHearingPages.map(({ path, listing }) => entry(path, dates.of(listing))),
    // Pages par type de bien ou de vente (maison, appartement, notaires, État) : au moins 3 ventes à
    // venir, même seuil que leur balise robots ; une lecture en échec n'ajoute pas la page.
    ...saleLandingPaths.map((path) => entry(path)),
  ];
}
