import "server-only";
import { neighboringDepartmentCodes } from "@/lib/department-neighbors";
import { departmentFromCode, type DepartmentRef } from "@/lib/department-pages";
import type { PublicTribunalDirectoryEntry } from "@/lib/public-tribunal-directory";
import { tryLoadPublicTribunalDirectory } from "@/lib/public-tribunal-directory.server";
import { ambiguousTribunalCodes, TRIBUNAL_PAGES_PATH, tribunalSlug } from "@/lib/tribunal-pages";
import { tryLoadUpcomingHearings } from "@/lib/upcoming-hearings.server";

/** Où une vente est listée ; `null` : sur aucune page de ce genre. */
export type SaleListing = { tribunal: string | null; department: string | null };

/** Au-delà, toutes les fiches sont expirées en un appel : un grand tribunal en a une centaine à trente jours. */
export const MAX_TARGETED_SALE_PAGES = 200;

/**
 * Les pages de tribunaux et de départements qui montrent ou comptent les ventes de ces lieux : toutes celles
 * du département de la vente, du département de son tribunal, et de leurs voisins.
 *
 * - Une page de département montre le nombre de ventes de ses voisins, et parfois leurs prochaines ventes.
 * - Une page de tribunal montre le nombre de ventes des autres tribunaux de la même zone et, quand elle n'a
 *   pas de vente, celles de la zone. Elle a pu être produite avant que son tribunal en ait une : ne prendre
 *   que les tribunaux aujourd'hui sans vente en oublierait.
 *
 * `null` quand la liste serait incomplète (tribunal ou département inconnu, référentiel en panne) :
 * l'appelant expire alors toutes ces pages. Pas de plafond : la liste ne dépasse jamais le nombre de ces
 * pages, et les expirer toutes par étiquette expirerait aussi les fiches, bien plus nombreuses.
 */
export async function pagesListingSales(
  listings: readonly SaleListing[],
): Promise<string[] | null> {
  const directory = await tryLoadPublicTribunalDirectory();
  if (directory.status === "error") return null;
  const ambiguous = ambiguousTribunalCodes(directory.items);
  const tribunalPage = (court: PublicTribunalDirectoryEntry) =>
    `${TRIBUNAL_PAGES_PATH}/${tribunalSlug(court, ambiguous)}`;
  const pages = new Set<string>();
  const zone = new Set<string>();
  const addZone = ({ code }: DepartmentRef) => {
    for (const near of [code, ...neighboringDepartmentCodes(code)]) zone.add(near);
  };

  for (const listing of listings) {
    if (listing.department !== null) {
      const department = departmentFromCode(listing.department);
      if (!department) return null;
      addZone(department);
    }
    if (listing.tribunal !== null) {
      const tribunal = directory.items.find((item) => item.code === listing.tribunal);
      if (!tribunal) return null;
      const department = departmentFromCode(tribunal.department);
      if (department) addZone(department);
      // Sans département, aucune autre page ne montre ce tribunal.
      else pages.add(tribunalPage(tribunal));
    }
  }

  for (const code of zone) {
    const department = departmentFromCode(code);
    if (department) pages.add(department.path);
  }
  for (const court of directory.items) {
    if (zone.has(departmentFromCode(court.department)?.code ?? "")) pages.add(tribunalPage(court));
  }
  return [...pages];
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
