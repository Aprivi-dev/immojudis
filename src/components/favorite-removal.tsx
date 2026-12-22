"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { QueryClient } from "@tanstack/react-query";
import { announceFavoriteAdded } from "@/components/favorite-feedback";
import { Button } from "@/components/ui/primitives";
import {
  addFavoriteSale,
  fetchFavoriteDossier,
  removeFavoriteSale,
  saveFavoriteDossier,
} from "@/lib/client-api";
import {
  favoriteDossierHasContent,
  favoriteDossierStatusLabel,
  filledFavoriteDossierFields,
  formatSurfaceInput,
  PREPARATION_STEP_KEYS,
  type FilledFavoriteDossierFields,
} from "@/lib/favorite-dossier-shared";
import type { RemovedFavoriteDossier } from "@/lib/favorites";
import { formatPrice } from "@/lib/format";
import { trackProductEvent } from "@/lib/product-events";
import * as queryKeys from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { userMessage } from "@/lib/user-messages";
import { VISIT_CHECKLIST_TITLE } from "@/lib/visit-checks";

/**
 * Retirer un favori supprime la ligne qui porte « Mon dossier » (`RemovedFavoriteDossier`). Ce module
 * en tient les deux garde-fous : une confirmation avant le retrait quand le dossier n'est pas vide, et
 * le rétablissement réel du dossier quand la personne annule. Il tient aussi la bascule du cœur
 * (`toggleFavoriteSale`), partagée par les cartes et la fiche.
 */

const CONTENT_LIST = new Intl.ListFormat("fr", { style: "long", type: "conjunction" });

type DossierContent = {
  /** « votre statut « … » et votre enchère plafond de 185 000 € » */
  text: string;
  /** Le verbe qui suit s'accorde au pluriel : plusieurs éléments, ou un seul au pluriel. */
  plural: boolean;
};

/** Ce que contient le dossier, nommé pour la personne ; `null` pour un dossier vide. */
function nameDossierContent(
  dossier: Partial<RemovedFavoriteDossier> | null | undefined,
): DossierContent | null {
  const fields = filledFavoriteDossierFields(dossier);
  const parts: DossierContent[] = [];
  if (fields.personalStatus) {
    parts.push({
      text: `votre statut « ${favoriteDossierStatusLabel(fields.personalStatus)} »`,
      plural: false,
    });
  }
  if (fields.bidCeilingEur != null) {
    parts.push({
      text: `votre enchère plafond de ${formatPrice(fields.bidCeilingEur)}`,
      plural: false,
    });
  }
  if (fields.userSurfaceM2 != null) {
    parts.push({
      text: `votre surface saisie de ${formatSurfaceInput(fields.userSurfaceM2)} m²`,
      plural: false,
    });
  }
  if (fields.preparationSteps) {
    const steps = fields.preparationSteps;
    const checked = PREPARATION_STEP_KEYS.filter((key) => steps[key]).length;
    parts.push(
      checked === 1
        ? { text: "votre étape de préparation cochée", plural: false }
        : { text: `vos ${checked} étapes de préparation cochées`, plural: true },
    );
  }
  if (fields.visitChecks) {
    const answers = Object.keys(fields.visitChecks).length;
    parts.push(
      answers === 1
        ? { text: `votre réponse de « ${VISIT_CHECKLIST_TITLE} »`, plural: false }
        : { text: `vos ${answers} réponses de « ${VISIT_CHECKLIST_TITLE} »`, plural: true },
    );
  }
  if (!parts.length) return null;
  return {
    text: CONTENT_LIST.format(parts.map((part) => part.text)),
    plural: parts.length > 1 || parts[0].plural,
  };
}

/**
 * Ce que contient le dossier, nommé pour la personne (« votre statut « … » et votre enchère
 * plafond de 185 000 € ») ; `null` pour un dossier vide.
 */
export function describeDossierContent(
  dossier: Partial<RemovedFavoriteDossier> | null | undefined,
): string | null {
  return nameDossierContent(dossier)?.text ?? null;
}

/** `userMessage` rend une ou plusieurs phrases ; une raison sans ponctuation finale en reçoit une. */
function asSentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/**
 * « Annuler » après un retrait : recrée le favori, puis y remet ce que la suppression avait
 * emporté de « Mon dossier » (route `favorites/dossier`). Chaque échec est dit tel quel : favori
 * non recréé (le dossier est alors perdu, et nommé), ou favori revenu sans tout son dossier (ce qui
 * manque est nommé). L'erreur levée garde la cause du premier échec.
 *
 * Deux écritures : les réponses à la liste de visite demandent un droit que le compte a pu perdre
 * depuis (fin d'abonnement) ; refusées, elles ne doivent pas emporter le statut ni l'enchère plafond.
 * Refusées pour ce droit (403), les ressaisir n'y changerait rien : le message dit ce qu'il faut.
 */
export async function restoreRemovedFavorite(
  saleId: string,
  dossier: RemovedFavoriteDossier | null | undefined,
): Promise<void> {
  let created: boolean;
  try {
    created = (await addFavoriteSale({ data: { saleId } })).created;
  } catch (error) {
    const content = describeDossierContent(dossier);
    throw new Error(
      [
        "Le favori n’a pas pu être rétabli.",
        asSentence(userMessage(error)),
        content ? `Votre dossier (${content}) est effacé.` : null,
      ]
        .filter(Boolean)
        .join(" "),
      { cause: error },
    );
  }
  // Remise en favori ailleurs entre-temps : son dossier est peut-être plus récent, on n'y touche pas.
  if (!created) return;
  const { visitChecks, ...fields } = filledFavoriteDossierFields(dossier);
  const lost: FilledFavoriteDossierFields = {};
  let restored = false;
  let answersRefused = false;
  let cause: unknown;
  for (const part of [fields, visitChecks ? { visitChecks } : {}]) {
    if (!Object.keys(part).length) continue;
    try {
      await saveFavoriteDossier({ data: { saleId, ...part } });
      restored = true;
    } catch (error) {
      cause ??= error;
      if ("visitChecks" in part && (error as { status?: unknown } | null)?.status === 403) {
        answersRefused = true;
      } else {
        Object.assign(lost, part);
      }
    }
  }
  if (!Object.keys(lost).length && !answersRefused) return;
  const missing = nameDossierContent(lost);
  const restoredPart = restored
    ? "Le favori et une partie de votre dossier sont rétablis"
    : "Le favori est rétabli";
  throw new Error(
    [
      !missing
        ? `${restoredPart}.`
        : restored
          ? `${restoredPart} ; ${missing.text} ${missing.plural ? "n’ont" : "n’a"} pas pu l’être.`
          : `${restoredPart}, mais pas votre dossier (${missing.text}). Ressaisissez-le sur la fiche de la vente.`,
      answersRefused
        ? `Vos réponses de « ${VISIT_CHECKLIST_TITLE} » n’ont pas pu être rétablies : leur enregistrement demande l’offre Analyse ou cette vente débloquée.`
        : null,
    ]
      .filter(Boolean)
      .join(" "),
    { cause },
  );
}

type PendingRemoval = { dossier: Partial<RemovedFavoriteDossier> | null };

function DossierLossSummary({ dossier }: PendingRemoval) {
  if (!dossier) {
    return (
      <>
        Si vous avez enregistré un statut, une enchère plafond, une surface saisie, des étapes
        cochées ou des réponses à « {VISIT_CHECKLIST_TITLE} » sur cette vente, ils seront effacés
        avec le favori.
      </>
    );
  }
  return <>Retirer ce favori efface aussi {describeDossierContent(dossier)}.</>;
}

/**
 * Confirmation du retrait d'un favori. `confirmRemoval(saleId)` lit « Mon dossier » ; s'il est vide
 * elle répond tout de suite `true`, sinon elle ouvre le dialogue et répond au choix de la personne.
 * Une lecture en échec ouvre le dialogue avec une formulation générale : mieux vaut un clic de
 * trop que l'effacement silencieux d'un dossier.
 *
 * `dialog` est à rendre à côté du bouton du cœur. Il est enveloppé : les clics et touches du
 * dialogue remontent sinon, par l'arbre React, jusqu'à la carte (lien, sélection) qui porte le cœur.
 */
export function useFavoriteRemovalConfirmation(): {
  confirmRemoval: (saleId: string) => Promise<boolean>;
  dialog: ReactNode;
} {
  const [pending, setPending] = useState<PendingRemoval | null>(null);
  const resolver = useRef<((confirmed: boolean) => void) | null>(null);

  const settle = useCallback((confirmed: boolean) => {
    resolver.current?.(confirmed);
    resolver.current = null;
    setPending(null);
  }, []);

  useEffect(
    () => () => {
      resolver.current?.(false);
      resolver.current = null;
    },
    [],
  );

  const confirmRemoval = useCallback(async (saleId: string): Promise<boolean> => {
    let dossier: PendingRemoval["dossier"] = null;
    try {
      dossier = (await fetchFavoriteDossier(saleId)).dossier;
      if (!favoriteDossierHasContent(dossier)) return true;
    } catch {
      dossier = null;
    }
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      setPending({ dossier });
    });
  }, []);

  const dialog = (
    <span
      className="contents"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <Dialog open={pending !== null} onOpenChange={(open) => (open ? undefined : settle(false))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Retirer cette vente de vos favoris ?</DialogTitle>
            <DialogDescription>
              {pending ? <DossierLossSummary dossier={pending.dossier} /> : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="secondary" onClick={() => settle(false)}>
              Garder en favori
            </Button>
            <Button variant="danger" onClick={() => settle(true)}>
              Retirer et effacer mon dossier
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </span>
  );

  return { confirmRemoval, dialog };
}

/**
 * Ajoute ou retire une vente des favoris, pour les deux cœurs (cartes de résultats, fiche) :
 * confirmation du retrait quand « Mon dossier » n'est pas vide, mesure et annonce de l'ajout, mise à
 * jour de l'état du cœur de la fiche et de la liste des favoris de la recherche, puis relecture.
 * `onToggled` reçoit le nouvel état et le dossier emporté dès que le serveur a confirmé ; une personne
 * qui renonce au retrait ne change rien. Un échec est dit dans un message, et la liste de la recherche
 * est relue.
 */
export async function toggleFavoriteSale({
  queryClient,
  userId,
  saleId,
  favorite,
  confirmRemoval,
  onToggled,
}: {
  queryClient: QueryClient;
  userId: string;
  saleId: string;
  /** État affiché au moment du clic. */
  favorite: boolean;
  confirmRemoval: (saleId: string) => Promise<boolean>;
  onToggled?: (favorite: boolean, removed: RemovedFavoriteDossier | null) => void;
}): Promise<void> {
  const searchFavoriteQueryKey = queryKeys.searchFavoriteStatusForUser(userId);
  try {
    await queryClient.cancelQueries({ queryKey: searchFavoriteQueryKey });
    let removed: RemovedFavoriteDossier | null = null;
    if (favorite) {
      // « Mon dossier » part avec la ligne : confirmation s'il n'est pas vide.
      if (!(await confirmRemoval(saleId))) return;
      removed = (await removeFavoriteSale({ saleId }))?.dossier ?? null;
    } else {
      const added = await addFavoriteSale({ data: { saleId } });
      trackProductEvent("favorite_added");
      void announceFavoriteAdded(queryClient, userId, added?.plan?.limit ?? null);
    }
    onToggled?.(!favorite, removed);
    queryClient.setQueryData(queryKeys.favoriteStatus(userId, saleId), !favorite);
    queryClient.setQueriesData<string[] | undefined>(
      { queryKey: searchFavoriteQueryKey },
      (favoriteSaleIds) => {
        const nextFavoriteSaleIds = new Set(favoriteSaleIds ?? []);
        if (favorite) nextFavoriteSaleIds.delete(saleId);
        else nextFavoriteSaleIds.add(saleId);
        return [...nextFavoriteSaleIds];
      },
    );
    // L'appelant garde son bouton désactivé jusqu'ici : le cœur du planning tient son état de la liste
    // relue. `invalidateQueries` ne rejette pas quand une relecture échoue : la bascule reste acquise.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.favorites(userId) }),
      queryClient.invalidateQueries({ queryKey: searchFavoriteQueryKey }),
    ]);
  } catch (error) {
    void queryClient.invalidateQueries({ queryKey: searchFavoriteQueryKey });
    toast.error(userMessage(error));
  }
}
