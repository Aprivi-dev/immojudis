import "server-only";
import { revalidatePath, revalidateTag } from "next/cache";
import { DEPARTMENT_PAGES_PATH, departmentFromCode } from "@/lib/department-pages";
import { DEPARTMENT_CATALOGUE_CACHE_TAG } from "@/lib/department-pages.server";
import type { ListingPage } from "@/lib/listing-page-dates.server";
import { PUBLIC_TRIBUNAL_ACTIVITY_CACHE_TAG } from "@/lib/public-tribunal-activity.server";
import {
  pagesListingSales,
  salePagesOfSameCourts,
  type SaleListing,
} from "@/lib/sale-listing-pages.server";
import { TRIBUNAL_PAGES_PATH } from "@/lib/tribunal-pages";
import { TRIBUNAL_SALES_CACHE_TAG } from "@/lib/tribunal-pages.server";
import { HEARINGS_PATH } from "@/lib/upcoming-hearings";
import { HEARINGS_CACHE_TAG } from "@/lib/upcoming-hearings.server";
import { withTimeout } from "@/lib/with-timeout";

/**
 * Next n'applique les expirations qu'à la fin de la requête : une lecture trop lente les perdrait toutes.
 * Passé ce délai, on expire large au lieu d'attendre.
 */
export const LISTING_READ_TIMEOUT_MS = 2_500;

function pagesInTime(read: Promise<string[] | null>): Promise<string[] | null> {
  return withTimeout(read, LISTING_READ_TIMEOUT_MS, () => new Error("Listing read timeout")).catch(
    () => null,
  );
}

/** Les pages qui montraient des ventes retirées ; toutes quand leur lieu est inconnu. */
export async function expirePagesOfWithdrawnSales(listings: SaleListing[] | undefined) {
  await Promise.all([
    expirePagesOfWithdrawnPlaces(listings),
    expireSalePagesOfSameHearing(listings),
  ]);
}

/**
 * Les pages dont la base vient de voir la liste changer (`refresh_listing_page_changes`), et celles qui
 * montrent les mêmes ventes : sans cela, une page peu visitée resterait plus vieille que la date annoncée
 * par le sitemap. Aucun changement : rien n'est lu ni expiré.
 *
 * Restent à leur propre durée de vie `/sales`, régénérée toutes les cinq minutes, et les fiches, que le
 * sitemap date de leur propre changement : les expirer à chaque passage coûterait plus qu'il n'apporte.
 */
export async function expireChangedListingPages(changes: readonly ListingPage[]) {
  const listings: SaleListing[] = [];
  for (const { kind, key = "" } of changes) {
    if (kind === "hearings") revalidatePath(HEARINGS_PATH);
    if (kind === "tribunal") listings.push({ tribunal: key, department: null });
    // Un département illisible n'a pas de page.
    if (kind === "department" && departmentFromCode(key)) {
      listings.push({ tribunal: null, department: key });
    }
  }
  if (!listings.length) return;
  revalidatePath(TRIBUNAL_PAGES_PATH);
  revalidatePath(DEPARTMENT_PAGES_PATH);
  // Sans étiquette, même en repli : elle expirerait toutes les fiches à chaque passage.
  expireTribunalAndDepartmentPages(await pagesInTime(pagesListingSales(listings)));
}

/**
 * Une étiquette de données expire toutes les pages qui ont lu ces données, fiches comprises. Les lectures
 * partagées (activité des tribunaux, catalogue des départements) ne sont donc expirées par étiquette que
 * pour un retrait dont le lieu est inconnu. Sinon le chemin suffit : une page expirée par son chemin
 * relit ses données au lieu de reprendre celles du cache, et les remet en cache pour les autres.
 */
async function expirePagesOfWithdrawnPlaces(listings: SaleListing[] | undefined) {
  const pages = listings ? await pagesInTime(pagesListingSales(listings)) : null;
  if (!pages) {
    revalidateTag(TRIBUNAL_SALES_CACHE_TAG, { expire: 0 });
    revalidateTag(PUBLIC_TRIBUNAL_ACTIVITY_CACHE_TAG, { expire: 0 });
    revalidateTag(DEPARTMENT_CATALOGUE_CACHE_TAG, { expire: 0 });
  }
  expireTribunalAndDepartmentPages(pages);
}

/** Ces pages de tribunaux et de départements ; `null` : toutes. */
function expireTribunalAndDepartmentPages(pages: string[] | null) {
  if (pages) {
    for (const page of pages) revalidatePath(page);
    return;
  }
  // Routes dynamiques : le motif avec le type « page » les couvre toutes.
  revalidatePath(`${TRIBUNAL_PAGES_PATH}/[slug]`, "page");
  revalidatePath(`${DEPARTMENT_PAGES_PATH}/[departement]`, "page");
}

/** Chaque fiche lit les audiences à venir : leur étiquette, elle aussi, les expire toutes. */
async function expireSalePagesOfSameHearing(listings: SaleListing[] | undefined) {
  const pages = listings ? await pagesInTime(salePagesOfSameCourts(listings)) : null;
  if (pages) for (const page of pages) revalidatePath(page);
  else revalidateTag(HEARINGS_CACHE_TAG, { expire: 0 });
}
