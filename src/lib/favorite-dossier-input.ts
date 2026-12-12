import { z } from "zod";
import {
  FAVORITE_DOSSIER_STATUSES,
  MIN_BID_CEILING_EUR,
  PREPARATION_STEP_KEYS,
} from "@/lib/favorite-dossier-shared";
import { MAX_SIMULATOR_AMOUNT_EUR } from "@/lib/simulator-limits";
import { MAX_ENTERED_SURFACE_M2 } from "@/lib/surface";
import { VISIT_CHECK_KEYS, VISIT_CHECK_VALUES } from "@/lib/visit-checks";

/**
 * Schémas du corps et de la requête de `/api/favorites/dossier` (point 68). Séparés de
 * `favorite-dossier-shared.ts`, que les composants importent pour les libellés et la saisie :
 * le navigateur n'a pas à télécharger zod pour valider ce que seule la route lit.
 */
export const favoriteDossierInputSchema = z
  .object({
    saleId: z.string().guid(),
    /** `null` efface le statut ; absent : le statut n'est pas modifié. */
    personalStatus: z.enum(FAVORITE_DOSSIER_STATUSES).nullable().optional(),
    /**
     * `null` efface le plafond ; absent : le plafond n'est pas modifié. En euros entiers, au moins
     * 1 € : un plafond de 0 € n'est pas une enchère (on efface le plafond avec `null`).
     */
    bidCeilingEur: z
      .number()
      .finite()
      .min(MIN_BID_CEILING_EUR, { message: "L’enchère plafond doit être supérieure à 0 €." })
      .max(MAX_SIMULATOR_AMOUNT_EUR)
      .transform((value) => Math.round(value))
      .nullable()
      .optional(),
    /**
     * « Surface lue dans les pièces », en m² : `null` l'efface ; absent : elle n'est pas modifiée.
     * Même borne que la contrainte de la base : strictement plus de 0, au plus 10 000 m².
     */
    userSurfaceM2: z
      .number()
      .finite()
      .gt(0, { message: "La surface doit être supérieure à 0 m²." })
      .max(MAX_ENTERED_SURFACE_M2, { message: "La surface ne peut pas dépasser 10 000 m²." })
      .transform((value) => Math.round(value * 100) / 100)
      .nullable()
      .optional(),
    /**
     * Étapes cochées de la liste « Préparer mon audience » : l'objet remplace celui enregistré, il porte
     * donc les quatre étapes (un objet partiel effacerait les autres) ; absent, rien n'est modifié.
     * `z.record` sur une énumération exige chaque clé et refuse les autres.
     */
    preparationSteps: z.record(z.enum(PREPARATION_STEP_KEYS), z.boolean()).optional(),
    /**
     * Réponses à « Ma liste pour la visite » : l'objet remplace celui enregistré (une réponse absente est
     * effacée, `{}` les efface toutes) ; absent, rien n'est modifié. Clés et valeurs fermées. Écrire une
     * réponse demande le droit `workspace.visitChecks` (`saveFavoriteDossier`) ; `{}` est permis à tous.
     */
    visitChecks: z.partialRecord(z.enum(VISIT_CHECK_KEYS), z.enum(VISIT_CHECK_VALUES)).optional(),
  })
  .refine(
    (value) =>
      value.personalStatus !== undefined ||
      value.bidCeilingEur !== undefined ||
      value.userSurfaceM2 !== undefined ||
      value.preparationSteps !== undefined ||
      value.visitChecks !== undefined,
    { message: "Aucune modification demandée." },
  );

export type FavoriteDossierInput = z.input<typeof favoriteDossierInputSchema>;
export type FavoriteDossierPayload = z.output<typeof favoriteDossierInputSchema>;

export const favoriteDossierQuerySchema = z.object({ saleId: z.string().guid() });
