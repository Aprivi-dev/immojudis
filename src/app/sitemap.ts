import type { MetadataRoute } from "next";
import { DEPARTMENT_PAGES_PATH, indexableDepartments } from "@/lib/department-pages";
import { tryLoadDepartmentCatalogue } from "@/lib/department-pages.server";
import {
  isPublicAdjudicationPricesEnabled,
  PUBLIC_ADJUDICATION_PRICES_PATH,
} from "@/lib/public-adjudication-prices";
import { loadPublicTribunalActivity } from "@/lib/public-tribunal-activity.server";
import { PREPARATION_PATH } from "@/lib/auction-preparation";
import { GUIDE_LAST_UPDATED } from "@/lib/guide-dates";
import { OBSERVATORY_LAST_UPDATED, OBSERVATORY_PATH } from "@/lib/observatory";
import { CONTENT_PAGES } from "@/lib/page-content";
import { newestResourceDate } from "@/lib/resource-articles";
import { loadIndexableSaleLandingPaths } from "@/lib/sale-landing-pages.server";
import { siteOrigin } from "@/lib/site-url";
import { loadTribunalAndHearingPaths } from "@/lib/sitemap-tribunal-hearing-pages.server";

// `/sitemap.xml` lists the static pages only. The articles have `/ressources/sitemap.xml`
// (app/ressources/sitemap.ts) and the sales `/sales/sitemap/0.xml`, `1.xml`… (app/sales/sitemap.ts);
// robots.txt lists the three. Served from the cache and rebuilt at most every hour (the data it
// reads is itself cached for an hour): a request no longer pays the 3.5 s of the full reading. Next.js
// wants a literal here; it must stay equal to PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS (a test
// checks it). A database that cannot be read leaves the courts and departments out of the file
// (see below), and the next revalidation brings them back.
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
  // No `lastmod`: the page lists a ranking of the whole catalogue, which changes with any new, changed
  // or withdrawn sale. No reliable date exists for it (the newest `updated_at` of a sale moves with
  // every collection run, and `content_changed_at` is null for a new sale), and a missing date
  // is better than a false one.
  ["/sales", null],
  ["/avocats", "2026-10-08"],
  ["/offres", "2026-10-28"],
  ["/comment-ca-marche", "2026-10-13"],
  [PREPARATION_PATH, "2026-12-09"],
  ["/ressources", newestResourceDate()], // the index lists every article
  ["/tribunaux", "2026-12-23"],
  ["/annonce-exemple", "2026-10-28"],
  ["/ventes-immobilieres-judiciaires", GUIDE_LAST_UPDATED], // same date as the guide page
  ["/simulateur-frais-encheres", "2026-10-13"],
  [OBSERVATORY_PATH, OBSERVATORY_LAST_UPDATED],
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
  // The departments follow the same rule as the courts: a read error leaves the index listed and
  // adds no department page (a passing outage must not remove them for good, nor invent them).
  // The readings are independent: they run together (the courts and hearings paths and the pages by
  // type of property or sale do not throw, see `loadTribunalAndHearingPaths` and
  // `loadIndexableSaleLandingPaths`).
  const [tribunals, departments, tribunalAndHearingPaths, saleLandingPaths] = await Promise.all([
    loadPublicTribunalActivity(),
    tryLoadDepartmentCatalogue(),
    loadTribunalAndHearingPaths(),
    loadIndexableSaleLandingPaths(),
  ]);
  const indexable = departments.status === "ok" ? indexableDepartments(departments.catalogue) : [];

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
    .map(([path, lastModified]) => ({
      url: `${origin}${path}`,
      ...(lastModified ? { lastModified } : {}),
    }));

  // The departments index is noindex while no department page qualifies (same predicate as the
  // page); a department page is listed from DEPARTMENT_PAGE_MIN_SALES upcoming sales. No
  // `lastModified`: the figures are rebuilt every hour, which is not a content change.
  const departmentPages =
    departments.status === "ok" && indexable.length === 0
      ? []
      : [{ url: `${origin}${DEPARTMENT_PAGES_PATH}` }];
  // Pages des tribunaux (au moins 1 vente à venir) et page des audiences (au moins 3 audiences) :
  // mêmes seuils que leur balise robots. Aucune date de modification, comme les départements.
  const tribunalAndHearingPages = tribunalAndHearingPaths.map((path) => ({
    url: `${origin}${path}`,
  }));
  return [
    ...pages,
    ...departmentPages,
    ...indexable.map((department) => ({ url: `${origin}${department.path}` })),
    ...tribunalAndHearingPages,
    // Pages par type de bien ou de vente (maison, appartement, notaires, État) : au moins 3 ventes à
    // venir, même seuil que leur balise robots ; une lecture en échec n'ajoute pas la page.
    ...saleLandingPaths.map((path) => ({ url: `${origin}${path}` })),
  ];
}
