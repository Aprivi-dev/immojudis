"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchSaleUnlocksOverview } from "@/lib/client-api";
import * as queryKeys from "@/lib/query-keys";

/**
 * Ce qu'une liste de ventes sait du déblocage du compte gratuit : les ventes que le compte a
 * débloquées, et si son déblocage gratuit reste disponible. `enabled` : seulement pour un compte
 * Découverte dont les droits sont connus.
 *
 * Tant que la réponse n'est pas là, ou si la dernière lecture a échoué, `freeUnlockAvailable` est
 * faux : une liste ne promet que ce qui est su. Un crédit de déblocage ne compte pas (il vient d'un achat).
 */
export function useSaleUnlocks(userId: string | null | undefined, enabled: boolean) {
  const query = useQuery({
    queryKey: queryKeys.saleUnlocksOverview(userId ?? null),
    queryFn: fetchSaleUnlocksOverview,
    enabled,
    staleTime: 60_000,
    retry: false,
  });
  const unlockedIds = useMemo(
    () => new Set((query.data?.sales ?? []).map(({ id }) => id)),
    [query.data],
  );
  const freeUnlockAvailable = query.isSuccess && (query.data.status.remaining ?? 0) > 0;
  return { query, unlockedIds, freeUnlockAvailable };
}
