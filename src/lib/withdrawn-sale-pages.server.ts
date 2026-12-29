import "server-only";
import { departmentFromCode } from "@/lib/department-pages";
import { neighboringDepartmentCodes } from "@/lib/department-neighbors";
import { tryLoadPublicTribunalDirectory } from "@/lib/public-tribunal-directory.server";
import { ambiguousTribunalCodes, TRIBUNAL_PAGES_PATH, tribunalSlug } from "@/lib/tribunal-pages";
import { tryLoadUpcomingHearings } from "@/lib/upcoming-hearings.server";

/** Où une vente était listée avant de quitter le catalogue ; `null` : sur aucune page de ce genre. */
export type SaleListing = { tribunal: string | null; department: string | null };

/** Au-delà, un grand retrait : toutes les pages sont expirées, en deux appels au lieu d'un par page. */
export const MAX_TARGETED_PAGES = 60;
/** Même raison pour les fiches : un grand tribunal en a une centaine à trente jours. */
export const MAX_TARGETED_SALE_PAGES = 200;

/**
 * Les pages de tribunaux et de départements où des ventes retirées étaient listées ou comptées :
 *
 * - la page du tribunal, et celles des autres tribunaux de son département, qui affichent son nombre
 *   de ventes ;
 * - la page du département de ce tribunal, qui l'affiche aussi ;
 * - la page du département de la vente, et celles des départements limitrophes, qui montrent son
 *   nombre de ventes et parfois ses prochaines ventes.
 *
 * `null` quand la liste serait incomplète (tribunal ou département inconnu, référentiel en panne) ou
 * trop longue : l'appelant expire alors toutes ces pages.
 */
export async function pagesListingSales(
  listings: readonly SaleListing[],
): Promise<string[] | null> {
  const directory = await tryLoadPublicTribunalDirectory();
  if (directory.status === "error") return null;
  const ambiguous = ambiguousTribunalCodes(directory.items);
  const pages = new Set<string>();

  for (const listing of listings) {
    if (listing.department !== null) {
      const department = departmentFromCode(listing.department);
      if (!department) return null;
      pages.add(department.path);
      for (const code of neighboringDepartmentCodes(department.code)) {
        const neighbor = departmentFromCode(code);
        if (neighbor) pages.add(neighbor.path);
      }
    }
    if (listing.tribunal !== null) {
      const tribunal = directory.items.find((item) => item.code === listing.tribunal);
      const department = departmentFromCode(tribunal?.department);
      if (!tribunal || !department) return null;
      pages.add(department.path);
      for (const court of directory.items) {
        if (departmentFromCode(court.department)?.code !== department.code) continue;
        pages.add(`${TRIBUNAL_PAGES_PATH}/${tribunalSlug(court, ambiguous)}`);
      }
    }
  }
  return pages.size > MAX_TARGETED_PAGES ? null : [...pages];
}

/**
 * Les fiches qui pouvaient montrer des ventes retirées dans « Les ventes de la même audience » : celles
 * des audiences à venir des mêmes tribunaux. Une vente sans code de tribunal (`null`) partage celles qui
 * n'en ont pas non plus. `null` quand les audiences sont illisibles ou les fiches trop nombreuses :
 * l'appelant expire alors toutes les fiches.
 */
export async function salePagesOfSameCourts(
  listings: readonly SaleListing[],
): Promise<string[] | null> {
  const read = await tryLoadUpcomingHearings();
  if (read.status === "error") return null;
  const courts = new Set(listings.map((listing) => listing.tribunal));
  const pages = read.hearings
    .filter((hearing) => courts.has(hearing.tribunalCode))
    .map((hearing) => `/sales/${hearing.id.toLowerCase()}`);
  return pages.length > MAX_TARGETED_SALE_PAGES ? null : pages;
}
