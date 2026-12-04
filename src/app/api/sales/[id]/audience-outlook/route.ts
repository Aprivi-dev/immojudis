import { z } from "zod";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { apiRoute } from "@/lib/api-route";
import { audienceOutlookTeaser, type AudienceOutlookResponse } from "@/lib/audience-outlook";
import { getAudienceOutlook } from "@/lib/audience-outlook.server";
import { readSaleThroughDoor, saleFeatureDoor } from "@/lib/entitlements.server";
import { enforceUserRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";

const saleIdSchema = z.string().guid();

/**
 * « La vente aura-t-elle vraiment lieu ? » et « Les frais préalables ». Offre Analyse, ou vente
 * débloquée (même droit que l'historique de la vente, dont les signaux sont tirés) : les signaux
 * et les montants. Un autre compte connecté apprend le nombre de signaux et si les frais sont
 * publiés, jamais le détail. La vente doit d'abord être visible du compte.
 */
export const GET = apiRoute<{ id: string }>(
  { scope: "audience-outlook", fallbackMessage: "Signaux sur la tenue de la vente indisponibles." },
  async (request, { params }): Promise<AudienceOutlookResponse> => {
    const saleId = saleIdSchema.parse(params.id);
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "audience-outlook",
      ...RATE_LIMIT_POLICIES.compute,
    });
    const door = await saleFeatureDoor(auth, "property.saleHistory", saleId);
    await readSaleThroughDoor(auth, saleId, door, "id");
    const outlook = await getAudienceOutlook(saleId);
    return door === null ? audienceOutlookTeaser(outlook) : outlook;
  },
);
