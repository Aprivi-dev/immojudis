"use client";

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { InvestorProfileLoadError } from "@/components/InvestorProfileLoadError";
import { useInvestorProfile } from "@/hooks/use-investor-profile";
import type { ExcludedPoint } from "@/lib/excluded-points-list";
import {
  DEFAULT_FILTER_STATE,
  readFilterState,
  subscribeFilterState,
  writeFilterState,
  type FilterState,
} from "@/lib/search/excluded-points-filter-state";
import type { SearchRowFilter } from "@/lib/search/search-service";
import type { HiddenSales } from "./ExcludedPointsSearch";
import type { ExcludedNoteFor } from "./SearchResultsList";

/** Le module du filtre et de la ligne des cartes, chargé par ce seul `import()`. */
const loadSearch = () => import("./ExcludedPointsSearch");

type SearchModule = Awaited<ReturnType<typeof loadSearch>>;

const NO_POINTS: readonly ExcludedPoint[] = [];

const serverFilterState = () => DEFAULT_FILTER_STATE;

export type ExcludedPointsSearch = {
  /**
   * Le filtre retenu dans l'onglet attend le compte, le profil ou son module : la recherche attend
   * aussi (liste publique comprise), pour ne pas montrer d'abord les ventes que la personne a choisi
   * de masquer.
   */
  pending: boolean;
  /** Le filtre de la liste, quand il est activé (à passer au service de recherche). */
  rowFilter: SearchRowFilter | undefined;
  /** La ligne « Contraire à vos choix : … » d'une carte de résultat. */
  noteFor: ExcludedNoteFor | undefined;
  /**
   * L'interrupteur et son compteur (`hidden` : voir `fetchSearchHiddenCount`) ; à leur place, pour un
   * compte Analyse dont le profil n'a pas pu être lu, ou dont le module n'a pas pu être téléchargé
   * alors qu'il a des points, l'échec et « Réessayer », que le filtre soit activé ou non.
   */
  controls: (hidden: HiddenSales | undefined) => ReactNode;
  /** Mention pour l'export et les « Repères » quand le filtre est activé. */
  exportNote: string | null;
};

/**
 * « Mes points à écarter » dans la recherche /sales : seulement pour un compte connecté qui a l'offre
 * Analyse (`analysisUserId`, `undefined` tant que le compte et ses droits ne sont pas connus) et au
 * moins un point enregistré ; sinon rien, ni interrupteur, ni ligne sur les cartes, et le module n'est
 * pas téléchargé. Seule exception, pour ce compte Analyse : un profil illisible, ou un module non
 * téléchargé, donne l'échec et « Réessayer » à la place de l'interrupteur, filtre activé ou non. Le
 * profil est lu ici ; la page ne voit jamais les points. L'état de l'interrupteur, gardé dans
 * l'onglet, est sans effet pour les autres comptes.
 * `onChange` : appelé à chaque choix de la personne (la page revient à la première page de résultats).
 */
export function useExcludedPointsSearch(
  analysisUserId: string | null | undefined,
  onChange: () => void,
): ExcludedPointsSearch {
  const {
    profile,
    loading,
    failed: profileFailed,
    retry: retryProfile,
    retrying,
  } = useInvestorProfile(analysisUserId);
  const points = profile?.excludedPoints ?? NO_POINTS;
  const eligible = Boolean(analysisUserId) && points.length > 0;
  // `"retrying"` : nouvel essai après un échec ; l'échec reste affiché, « Réessayer » inactif.
  const [loaded, setLoaded] = useState<SearchModule | "failed" | "retrying" | null>(null);
  useEffect(() => {
    if (!eligible || (loaded && loaded !== "retrying")) return;
    let active = true;
    // Module non téléchargé (réseau coupé) : ni filtre ni ligne, la recherche reste servie sans eux.
    loadSearch().then(
      (module) => active && setLoaded(module),
      () => active && setLoaded("failed"),
    );
    return () => {
      active = false;
    };
  }, [eligible, loaded]);
  const state = useSyncExternalStore(subscribeFilterState, readFilterState, serverFilterState);
  // Hors d'un compte éligible, aucun téléchargement ne part : l'état du module ne compte pas (ni échec
  // à montrer, ni « Réessayer » inactif en attente d'un chargement qui ne viendrait pas).
  const moduleState = eligible ? loaded : null;
  const module = typeof moduleState === "object" ? moduleState : null;
  const moduleFailed = moduleState === "failed" || moduleState === "retrying";

  const rowFilter = useMemo(() => module?.rowFilterFor(points, state), [module, points, state]);
  const noteFor = useMemo(() => module?.excludedNoteFor(points), [module, points]);
  const loadFailed = Boolean(analysisUserId) && (profileFailed || moduleFailed);
  return {
    pending:
      state.hide &&
      (analysisUserId === undefined ||
        (analysisUserId !== null && (loading || (eligible && loaded === null)))),
    rowFilter,
    noteFor,
    controls: (hidden) =>
      loadFailed ? (
        <div className="border-t border-line-soft pb-3 pt-1">
          <InvestorProfileLoadError
            message="Vos points à écarter n’ont pas pu être chargés."
            // Une relecture de fond du profil ne bloque que le « Réessayer » d'un profil en échec.
            retrying={(profileFailed && retrying) || moduleState === "retrying"}
            retry={() => {
              if (profileFailed) retryProfile();
              if (loaded === "failed") setLoaded("retrying");
            }}
          />
        </div>
      ) : module ? (
        <module.ExcludedPointsControls
          points={points}
          state={state}
          hidden={hidden}
          onChange={(next: FilterState) => {
            writeFilterState(next);
            onChange();
          }}
        />
      ) : null,
    exportNote: module && state.hide ? module.EXPORT_NOTE : null,
  };
}
