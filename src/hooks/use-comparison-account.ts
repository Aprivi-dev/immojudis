import { useCallback } from "react";
import { useFeeRegimes } from "@/components/FeeRegimesProvider";
import { useAccessPlanQuery } from "@/hooks/use-access-plan";
import { useSaleUnlocks } from "@/hooks/use-sale-unlocks";
import { fetchFavoriteDossier } from "@/lib/client-api/favorites";
import { savedBidCeiling } from "@/lib/favorite-dossier-shared";
import { feeRegimeKeysForVenue } from "@/lib/fee-regime-open";
import { fetchComparedVisits } from "@/lib/search/compared-visits";
import type { ComparisonViewer } from "@/lib/search/comparison-rows";
import type { ComparedSale } from "@/lib/search/sale-comparison";

/** Ce que le compte (ou le visiteur, sans `userId`) lit et se voit proposer dans le comparateur. */
export function useComparisonAccount(
  items: readonly ComparedSale[],
  userId: string | null,
): { viewer: ComparisonViewer; unlockOffered: boolean } {
  const { data, error } = useAccessPlanQuery(userId);
  const discovery = data ? !data.plan.hasAnalysisAccess : null;
  const readVisits = useCallback(
    async (saleId: string) => {
      if (discovery === null) throw error;
      return fetchComparedVisits(saleId, { discovery });
    },
    [discovery, error],
  );

  // Un lecteur par compte : `useComparisonFacts` n'affiche que ce qu'a lu le lecteur en cours.
  const readCeiling = useCallback(
    async (saleId: string) =>
      userId ? savedBidCeiling((await fetchFavoriteDossier(saleId)).dossier) : null,
    [userId],
  );

  // Même règle que la ligne des cartes (`listingAccessLine`). Rien n'est demandé au serveur : la liste de
  // ventes derrière la fenêtre a déjà lu l'état du déblocage.
  const { unlockedIds, freeUnlockAvailable } = useSaleUnlocks(userId, false);
  const openFeeRegimes = useFeeRegimes()?.open;
  const unlockOffered =
    freeUnlockAvailable &&
    items.some(
      ({ id, venueType }) =>
        !unlockedIds.has(id) && feeRegimeKeysForVenue(venueType, openFeeRegimes).length > 0,
    );

  const rightsKnown = discovery !== null || error != null;
  return {
    viewer: userId
      ? { kind: "account", readVisits: rightsKnown ? readVisits : null, readCeiling }
      : { kind: "visitor" },
    unlockOffered,
  };
}
