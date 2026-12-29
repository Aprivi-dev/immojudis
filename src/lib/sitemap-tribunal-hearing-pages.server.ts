import "server-only";
import { tryLoadDepartmentCatalogue } from "@/lib/department-pages.server";
import type { ListingPage } from "@/lib/listing-page-dates.server";
import { loadPublicTribunalActivity } from "@/lib/public-tribunal-activity.server";
import { tryLoadPublicTribunalDirectory } from "@/lib/public-tribunal-directory.server";
import { isProductionRuntime } from "@/lib/runtime-phase";
import { indexableTribunalPages } from "@/lib/tribunal-page-content";
import {
  HEARINGS_PATH,
  dedupeHearings,
  isHearingsPageIndexable,
  windowHearings,
} from "@/lib/upcoming-hearings";
import { tryLoadUpcomingHearings } from "@/lib/upcoming-hearings.server";

type ListedPage = { path: string; listing: ListingPage };

/**
 * Adresses des pages `/tribunaux/[slug]` et `/audiences-a-venir` pour le sitemap : seulement celles
 * qui sont indexables, par les mêmes fonctions que leur balise `robots` (`isTribunalPageIndexable`,
 * `isHearingsPageIndexable`). Les doublons que la page d'un tribunal écarte de son compteur ne changent
 * rien ici : il lui reste toujours au moins une vente.
 *
 * En production, une lecture de tribunaux en échec lève : mieux vaut un sitemap en erreur, relu plus tard,
 * qu'une liste amputée. Celle des audiences, qui ne porte qu'une adresse, ne fait que la retirer. Pendant
 * le build, seules manquent les pages que l'échec empêche de connaître. `listing` dit au sitemap quelle
 * liste date la page.
 */
export async function loadTribunalAndHearingPages(): Promise<ListedPage[]> {
  try {
    const [tribunals, directory, catalogue, hearings] = await Promise.all([
      loadPublicTribunalActivity(),
      tryLoadPublicTribunalDirectory(),
      tryLoadDepartmentCatalogue(),
      tryLoadUpcomingHearings(),
    ]);
    if (
      isProductionRuntime() &&
      [tribunals, directory, catalogue].some(({ status }) => status === "error")
    ) {
      throw new Error("Lecture incomplète des tribunaux.");
    }
    const pages: ListedPage[] = [];
    if (tribunals.status === "ok") {
      pages.push(
        ...indexableTribunalPages(
          tribunals.items,
          directory.status === "ok" ? directory.items : [],
          catalogue.status === "ok" ? catalogue.catalogue : null,
        ).map((page) => ({
          path: page.path,
          listing: { kind: "tribunal" as const, key: page.activity.code },
        })),
      );
    }
    if (hearings.status === "ok") {
      const windows = windowHearings(dedupeHearings(hearings.hearings));
      if (isHearingsPageIndexable(windows.weekCount + windows.laterCount)) {
        pages.push({ path: HEARINGS_PATH, listing: { kind: "hearings" } });
      }
    }
    return pages;
  } catch (error) {
    if (isProductionRuntime()) throw error;
    console.warn("[sitemap] Pages des tribunaux et des audiences indisponibles:", error);
    return [];
  }
}
