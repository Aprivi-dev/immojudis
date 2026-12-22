"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchSaleUnlocksOverview } from "@/lib/client-api";
import { isFreeUnlockAvailable } from "@/lib/free-unlock-available";
import * as queryKeys from "@/lib/query-keys";

/** Le déblocage du compte et ses ventes débloquées : une seule lecture, partagée par toutes les pages. */
export function useSaleUnlocksOverview(userId: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.saleUnlocksOverview(userId ?? null),
    queryFn: fetchSaleUnlocksOverview,
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/**
 * Ce qu'une liste de ventes sait du déblocage du compte gratuit : les ventes que le compte a
 * débloquées, et si son déblocage gratuit reste disponible. `enabled` : seulement pour un compte
 * Découverte dont les droits sont connus.
 *
 * `freeUnlockAvailable` est faux tant qu'aucune réponse n'est arrivée et quand la dernière lecture a
 * échoué. Une réponse ancienne vaut jusqu'à l'arrivée de la suivante, pour que la ligne ne clignote
 * pas à chaque relecture : elle peut donc promettre un déblocage utilisé entre-temps ailleurs.
 */
export function useSaleUnlocks(userId: string | null | undefined, enabled: boolean) {
  const query = useSaleUnlocksOverview(userId, enabled);
  const unlockedIds = useMemo(
    () => new Set((query.data?.sales ?? []).map(({ id }) => id)),
    [query.data],
  );
  const freeUnlockAvailable = query.isSuccess && isFreeUnlockAvailable(query.data.status);
  return { query, unlockedIds, freeUnlockAvailable };
}
