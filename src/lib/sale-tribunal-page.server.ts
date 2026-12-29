import "server-only";
import { loadPublicTribunalActivity } from "@/lib/public-tribunal-activity.server";
import { tryLoadPublicTribunalDirectory } from "@/lib/public-tribunal-directory.server";
import {
  ambiguousTribunalCodes,
  emptyTribunalActivity,
  tribunalPages,
  type TribunalPage,
} from "@/lib/tribunal-pages";

/**
 * La page du tribunal d'une vente, à l'adresse où elle est publiée, ou `null` : tribunal inconnu, ou
 * lecture en échec. Même règle que la page elle-même (`/tribunaux/[slug]`) : les tribunaux à ventes
 * d'abord, puis le référentiel complet, sans lequel on ne sait pas si un nom est partagé par deux
 * tribunaux. Ne lève pas : la fiche garde alors le lien par code, que la page redirige.
 */
export async function loadSaleTribunalPage(code: string): Promise<TribunalPage | null> {
  const [activity, directory] = await Promise.all([
    loadPublicTribunalActivity(),
    tryLoadPublicTribunalDirectory(),
  ]);
  if (activity.status === "error" || directory.status === "error") return null;
  const known = directory.items.find((entry) => entry.code === code);
  const tribunal =
    activity.items.find((item) => item.code === code) ?? (known && emptyTribunalActivity(known));
  if (!tribunal) return null;
  const ambiguous = ambiguousTribunalCodes([...activity.items, ...directory.items]);
  return tribunalPages([tribunal], ambiguous)[0];
}
