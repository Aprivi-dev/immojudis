import { findAlertCommune, alertCommuneInputSchema } from "@/lib/alert-commune";
import { apiRoute } from "@/lib/api-route";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { enforceUserRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";

/**
 * La commune que suivra une alerte, vérifiée avant de la créer. `POST` : le texte tapé ne passe pas dans une
 * adresse, que gardent les journaux.
 */
export const POST = apiRoute(
  { scope: "api.alerts.commune", fallbackMessage: "Vérification de la ville indisponible" },
  async (request, { api }) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "alerts.commune",
      ...RATE_LIMIT_POLICIES.compute,
      context: api,
    });
    return findAlertCommune(alertCommuneInputSchema.parse(await request.json()));
  },
);
