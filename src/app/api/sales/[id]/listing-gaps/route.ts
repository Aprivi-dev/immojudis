import { z } from "zod";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { type ApiRequestContext, addApiLogFields } from "@/lib/api-observability";
import { apiRoute } from "@/lib/api-route";
import {
  countDossierAiRequest,
  type DossierAiRequestOutcome,
} from "@/lib/dossier-ai-request-outcomes.server";
import {
  chargedDossierAiCall,
  dossierAiConfigured,
  dossierAiLogFields,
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
  type ListingGapsResult,
} from "@/lib/listing-gaps.server";
import { enforceDailyOperationLimits, enforceUserRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";

/** Un premier calcul appelle le modèle (jusqu'à 45 s) ; les lectures suivantes viennent de la base. */
export const maxDuration = 60;

const saleIdSchema = z.string().guid();

const UNAVAILABLE: ListingGapsResponse = { access: "full", status: "unavailable", gaps: [] };

/** Ce que la route répond, et l'issue comptée pour la demande. */
type GapsRead = { outcome: DossierAiRequestOutcome<"listing_gaps">; value: ListingGapsResponse };

/**
 * Réponse au compte d'un résultat, gardé (`served_cached`) ou calculé (`served`), et son issue. Un refus
 * par nos contrôles laisse le bloc masqué (un nouvel essai rendrait le même refus) et se compte au journal.
 */
function gapsAnswer(
  api: ApiRequestContext,
  result: ListingGapsResult,
  servedAs: "served" | "served_cached",
): GapsRead {
  if (result.status === "ready") {
    return { outcome: servedAs, value: { access: "full", status: "ready", gaps: result.gaps } };
  }
  addApiLogFields(api, dossierAiLogFields("withheld"));
  return { outcome: "withheld", value: UNAVAILABLE };
}

/**
 * « Ce que l'annonce ne dit pas » : les écarts entre l'annonce et les pièces. Offre Analyse, ou
 * vente débloquée (même droit que la lecture des pièces, dont les écarts reprennent les passages).
 * Un autre compte connecté apprend seulement que la comparaison existe,
 * et ne déclenche aucun calcul.
 *
 * Une fois la vente lue avec le droit du compte, l'issue de la demande est comptée, sans le compte ni la
 * vente (`dossier-ai-request-outcomes.server`). L'aperçu d'un compte sans droit ne l'est pas.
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

    const read = await countDossierAiRequest(
      auth,
      "listing_gaps",
      door,
      async (): Promise<GapsRead> => {
        // Opposition d'une personne nommée : aucune lecture par un modèle, même à partir de points déjà
        // relevés.
        if ((await saleReadingSource(saleId)).excluded)
          return { outcome: "excluded", value: UNAVAILABLE };
        const reading = await getDocumentReading(saleId);
        if (reading.status === "pending")
          return { outcome: "pending", value: { access: "full", status: "pending", gaps: [] } };
        if (reading.status !== "completed" || reading.points.length === 0)
          return { outcome: "no_documents", value: UNAVAILABLE };

        const listingText = listingTextForGaps(sale);
        // Avant le plafond journalier : un résultat gardé, refus compris, ne coûte rien.
        const cached = await readCachedListingGaps(listingText, reading.points);
        if (cached) return gapsAnswer(api, cached, "served_cached");
        if (!dossierAiConfigured()) {
          // Sans clé, le bloc ne s'affiche pas ; la ligne de journal le dit.
          addApiLogFields(api, dossierAiLogFields("not_configured"));
          return { outcome: "not_configured", value: UNAVAILABLE };
        }

        const plan = await resolvePlanEntitlements(auth);
        const charge = await enforceDailyOperationLimits({
          request,
          userId: auth.userId,
          operation: "listingGaps",
          launchOffer: plan.launchOffer === true,
        });
        // Une panne du modèle répond 503 (`DossierAiUnavailableError`) : la fiche dit que l'analyse est
        // indisponible ; si le fournisseur n'a rien produit, le décompte du jour est rendu.
        return gapsAnswer(
          api,
          await chargedDossierAiCall(charge, () => computeListingGaps(listingText, reading.points)),
          "served",
        );
      },
    );
    return read.value;
  },
);
