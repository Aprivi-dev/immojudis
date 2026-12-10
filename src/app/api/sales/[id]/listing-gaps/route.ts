import { z } from "zod";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { apiRoute } from "@/lib/api-route";
import {
  DossierAiUnavailableError,
  dossierAiConfigured,
  noteDossierAiFailure,
} from "@/lib/dossier-ai.server";
import { getDocumentReading } from "@/lib/document-reading.server";
import { saleReadingSource } from "@/lib/dossier-question.server";
import {
  getSaleForDoor,
  readSaleThroughDoor,
  resolvePlanEntitlements,
  saleFeatureDoor,
} from "@/lib/entitlements.server";
import type { ListingGapsResponse } from "@/lib/listing-gaps";
import {
  computeListingGaps,
  listingTextForGaps,
  readCachedListingGaps,
} from "@/lib/listing-gaps.server";
import { enforceDailyOperationLimits, enforceUserRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";

/** Un premier calcul appelle le modèle (jusqu'à 45 s) ; les lectures suivantes viennent de la base. */
export const maxDuration = 60;

const saleIdSchema = z.string().guid();

/**
 * « Ce que l'annonce ne dit pas » : les écarts entre l'annonce et les pièces. Offre Analyse, ou
 * vente débloquée (même droit que la lecture des pièces, dont les écarts reprennent les passages).
 * Un autre compte connecté apprend seulement que la comparaison existe,
 * et ne déclenche aucun calcul.
 */
export const GET = apiRoute<{ id: string }>(
  {
    scope: "listing-gaps",
    fallbackMessage: "Comparaison de l’annonce et des pièces indisponible.",
  },
  async (request, { api, params }): Promise<ListingGapsResponse> => {
    const saleId = saleIdSchema.parse(params.id);
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "listing-gaps",
      ...RATE_LIMIT_POLICIES.compute,
    });
    const door = await saleFeatureDoor(auth, "property.documentReading", saleId);
    if (door === null) {
      await readSaleThroughDoor(auth, saleId, null, "id");
      return { access: "teaser" };
    }
    const { sale } = await getSaleForDoor(auth, saleId, door);

    // Opposition d'une personne nommée : aucune lecture par un modèle, même à partir de points déjà relevés.
    if ((await saleReadingSource(saleId)).excluded)
      return { access: "full", status: "unavailable", gaps: [] };
    const reading = await getDocumentReading(saleId);
    if (reading.status === "pending") return { access: "full", status: "pending", gaps: [] };
    if (reading.status !== "completed" || reading.points.length === 0)
      return { access: "full", status: "unavailable", gaps: [] };

    const listingText = listingTextForGaps(sale);
    const cached = await readCachedListingGaps(listingText, reading.points);
    if (cached) return { access: "full", status: "ready", gaps: cached };
    if (!dossierAiConfigured()) {
      // Sans clé, le bloc ne s'affiche pas ; la ligne de journal le dit.
      noteDossierAiFailure(api, new DossierAiUnavailableError("not_configured"));
      return { access: "full", status: "unavailable", gaps: [] };
    }

    const plan = await resolvePlanEntitlements(auth);
    await enforceDailyOperationLimits({
      request,
      userId: auth.userId,
      operation: "listingGaps",
      launchOffer: plan.launchOffer === true,
    });
    try {
      const gaps = await computeListingGaps(listingText, reading.points);
      return { access: "full", status: "ready", gaps };
    } catch (error) {
      const failure = noteDossierAiFailure(api, error);
      // Réponse refusée par nos contrôles : le refus est gardé, un nouvel essai rendrait le même. Le
      // bloc reste masqué. Toute autre panne répond 503 : la fiche dit que l'analyse est indisponible.
      if (failure instanceof DossierAiUnavailableError && failure.reason === "withheld") {
        return { access: "full", status: "unavailable", gaps: [] };
      }
      throw failure;
    }
  },
);
