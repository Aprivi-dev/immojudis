import "server-only";
import { tryLoadDepartmentCatalogue } from "@/lib/department-pages.server";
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

/**
 * Adresses des pages `/tribunaux/[slug]` et `/audiences-a-venir` pour le sitemap : seulement celles
 * qui sont indexables, par les mêmes fonctions que leur balise `robots` (`isTribunalPageIndexable`,
 * `isHearingsPageIndexable`). Les doublons que la page d'un tribunal écarte de son compteur ne changent
 * rien ici : il lui reste toujours au moins une vente.
 *
 * Une lecture en échec ne retire ni n'ajoute de page : en production elle lève, et le dernier sitemap
 * produit reste servi (voir `isProductionRuntime`). Pendant le build, sans version précédente, seules
 * manquent les pages qu'elle empêche de connaître. Sans `lastModified` : les chiffres sont refaits toutes
 * les heures, ce qui n'est pas une modification du contenu.
 */
export async function loadTribunalAndHearingPaths(): Promise<string[]> {
  try {
    const [tribunals, directory, catalogue, hearings] = await Promise.all([
      loadPublicTribunalActivity(),
      tryLoadPublicTribunalDirectory(),
      tryLoadDepartmentCatalogue(),
      tryLoadUpcomingHearings(),
    ]);
    if (
      isProductionRuntime() &&
      [tribunals, directory, catalogue, hearings].some(({ status }) => status === "error")
    ) {
      throw new Error("Lecture incomplète des tribunaux ou des audiences.");
    }
    const paths: string[] = [];
    if (tribunals.status === "ok") {
      paths.push(
        ...indexableTribunalPages(
          tribunals.items,
          directory.status === "ok" ? directory.items : [],
          catalogue.status === "ok" ? catalogue.catalogue : null,
        ).map((page) => page.path),
      );
    }
    if (hearings.status === "ok") {
      const windows = windowHearings(dedupeHearings(hearings.hearings));
      if (isHearingsPageIndexable(windows.weekCount + windows.laterCount)) {
        paths.push(HEARINGS_PATH);
      }
    }
    return paths;
  } catch (error) {
    if (isProductionRuntime()) throw error;
    console.warn("[sitemap] Pages des tribunaux et des audiences indisponibles:", error);
    return [];
  }
}
