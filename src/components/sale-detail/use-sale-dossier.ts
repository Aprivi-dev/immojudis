"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { fetchFavoriteDossier, saveFavoriteDossier } from "@/lib/client-api";
import {
  savedBidCeiling,
  type FavoriteDossierInput,
  type FavoriteDossierResponse,
} from "@/lib/favorite-dossier-shared";
import * as queryKeys from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { userMessage } from "@/lib/user-messages";
import type { VisitCheckKey, VisitCheckValue, VisitChecks } from "@/lib/visit-checks";

/** La réponse d'une ligne de « Ma liste pour la visite » ; sans `value`, la réponse est retirée. */
export type VisitCheckChange = { key: VisitCheckKey; value?: VisitCheckValue };

function withVisitCheck(checks: VisitChecks, { key, value }: VisitCheckChange): VisitChecks {
  const next = { ...checks };
  if (value) next[key] = value;
  else delete next[key];
  return next;
}

type DossierChanges = Omit<FavoriteDossierInput, "saleId"> & {
  /**
   * La réponse d'une seule ligne. Le serveur remplace toutes les réponses : la demande part de celles
   * du dossier au moment de l'envoi, plus celle-ci. Deux clics rapides sur deux lignes n'en perdent
   * donc aucune ; `visitChecks` (`{}` pour tout effacer) remplace tout, tel quel.
   */
  visitCheck?: VisitCheckChange;
};

/**
 * « Mon dossier » d'une vente (statut, enchère plafond, surface saisie, étapes cochées et réponses de
 * « Ma liste pour la visite », enregistrés sur le compte), lu et écrit avec la même clé de requête par la
 * carte « Mon dossier », le panneau de la fiche, le bouton « Enregistrer ce plafond », la liste des
 * étapes, la liste de visite et la barre du bas : ils se tiennent à jour ensemble. `enabled: false` :
 * rien n'est lu (la fiche de démonstration).
 */
export function useSaleDossier(saleId: string, { enabled = true }: { enabled?: boolean } = {}) {
  const { user, loading } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?.id ?? null;
  const dossierKey = queryKeys.favoriteDossier(userId, saleId);
  const query = useQuery({
    queryKey: dossierKey,
    queryFn: () => fetchFavoriteDossier(saleId),
    enabled: enabled && Boolean(userId) && !loading,
  });
  /** Cet enregistrement est le dernier en cours pour ce dossier (il compte encore parmi eux). */
  const lastPending = () => queryClient.isMutating({ mutationKey: dossierKey }) <= 1;
  const cachedDossier = () =>
    queryClient.getQueryData<FavoriteDossierResponse>(dossierKey)?.dossier;
  const save = useMutation({
    mutationKey: dossierKey,
    // Un seul enregistrement à la fois par dossier, d'où qu'il parte : chaque réponse est la ligne entière,
    // et la dernière posée est celle de la dernière demande.
    scope: { id: `favorite-dossier:${saleId}` },
    mutationFn: ({ visitCheck, ...changes }: DossierChanges) =>
      saveFavoriteDossier({
        data: {
          saleId,
          ...changes,
          ...(visitCheck
            ? { visitChecks: withVisitCheck(cachedDossier()?.visitChecks ?? {}, visitCheck) }
            : {}),
        },
      }),
    onMutate: async ({ visitCheck, ...changes }) => {
      // Une lecture en cours, partie avant l'enregistrement, ne doit pas reposer l'état d'avant. Sans
      // lecture en cours, rien n'est attendu : la case se coche dans le même rendu que le clic.
      if (queryClient.isFetching({ queryKey: dossierKey }) > 0) {
        await queryClient.cancelQueries({ queryKey: dossierKey });
      }
      const previous = queryClient.getQueryData<FavoriteDossierResponse>(dossierKey);
      // Les cases cochées et les réponses de la liste de visite se lisent tout de suite (la barre du
      // bas lit aussi les cases). Les autres champs attendent la réponse : le serveur les arrondit et
      // en date l'enregistrement.
      const { preparationSteps } = changes;
      const visitChecks =
        visitCheck && previous
          ? withVisitCheck(previous.dossier.visitChecks ?? {}, visitCheck)
          : changes.visitChecks;
      if (previous && (preparationSteps || visitChecks)) {
        queryClient.setQueryData<FavoriteDossierResponse>(dossierKey, {
          dossier: {
            ...previous.dossier,
            ...(preparationSteps ? { preparationSteps } : {}),
            ...(visitChecks ? { visitChecks } : {}),
          },
        });
      }
      return { previous };
    },
    onSuccess: (response: FavoriteDossierResponse) => {
      // Une réponse plus ancienne que des cases cochées depuis ne les défait pas : la dernière réponse
      // portera la ligne entière.
      if (lastPending()) queryClient.setQueryData(dossierKey, response);
      void queryClient.invalidateQueries({ queryKey: queryKeys.favorites(userId), exact: true });
    },
    onError: (error: unknown, _changes, context) => {
      if (lastPending()) {
        // Retour à l'état d'avant, puis relecture : après plusieurs clics, l'état d'avant n'était
        // peut-être pas enregistré.
        if (context?.previous) queryClient.setQueryData(dossierKey, context.previous);
        void queryClient.invalidateQueries({ queryKey: dossierKey, exact: true });
      } else if ((error as { status?: unknown } | null)?.status === 404) {
        // 404 : la vente n'est plus suivie (retirée des favoris ailleurs) ; le dossier relu le dit.
        void queryClient.invalidateQueries({ queryKey: dossierKey, exact: true });
      }
      toast.error(userMessage(error, "Impossible d’enregistrer votre dossier."));
    },
  });
  const dossier = query.data?.dossier ?? null;
  const savedCeiling = savedBidCeiling(dossier);
  return { userId, loading, query, dossier, savedCeiling, save };
}
