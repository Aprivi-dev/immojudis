"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { fetchFavoriteDossier, saveFavoriteDossier } from "@/lib/client-api";
import type { FavoriteDossierInput, FavoriteDossierResponse } from "@/lib/favorite-dossier-shared";
import * as queryKeys from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { userMessage } from "@/lib/user-messages";

/**
 * « Mon dossier » d'une vente (statut, enchère plafond, surface saisie et étapes cochées, enregistrés sur
 * le compte), lu et écrit avec la même clé de requête par la carte « Mon dossier », le panneau de la
 * fiche, le bouton « Enregistrer ce plafond » et la liste des étapes : ils se tiennent à jour ensemble.
 */
export function useSaleDossier(saleId: string) {
  const { user, loading } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?.id ?? null;
  const dossierKey = queryKeys.favoriteDossier(userId, saleId);
  const query = useQuery({
    queryKey: dossierKey,
    queryFn: () => fetchFavoriteDossier(saleId),
    enabled: Boolean(userId) && !loading,
  });
  const save = useMutation({
    // Un seul enregistrement à la fois par dossier, d'où qu'il parte : chaque réponse est la ligne entière,
    // et la dernière posée est celle de la dernière demande.
    scope: { id: `favorite-dossier:${saleId}` },
    mutationFn: (changes: Omit<FavoriteDossierInput, "saleId">) =>
      saveFavoriteDossier({ data: { saleId, ...changes } }),
    // Une lecture en cours, partie avant l'enregistrement, ne doit pas reposer l'état d'avant.
    onMutate: () => queryClient.cancelQueries({ queryKey: dossierKey }),
    onSuccess: (response: FavoriteDossierResponse) => {
      queryClient.setQueryData(dossierKey, response);
      void queryClient.invalidateQueries({ queryKey: queryKeys.favorites(userId), exact: true });
    },
    onError: (error: unknown) => {
      // 404 : la vente n'est plus suivie (retirée des favoris ailleurs) ; le dossier relu le dit.
      if ((error as { status?: unknown } | null)?.status === 404) {
        void queryClient.invalidateQueries({ queryKey: dossierKey, exact: true });
      }
      toast.error(userMessage(error, "Impossible d’enregistrer votre dossier."));
    },
  });
  const dossier = query.data?.dossier ?? null;
  // Un plafond de 0 € n'existe pas : une ancienne valeur nulle compte comme absente.
  const savedCeiling =
    dossier?.bidCeilingEur != null && dossier.bidCeilingEur > 0 ? dossier.bidCeilingEur : null;
  return { userId, loading, query, dossier, savedCeiling, save };
}
