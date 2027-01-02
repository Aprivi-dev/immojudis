import { z } from "zod";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { apiRoute } from "@/lib/api-route";
import { getSaleForDoor } from "@/lib/entitlements.server";
import { assertLandReportAccess } from "@/lib/land-report-access.server";
import { enforceUserRateLimit } from "@/lib/rate-limit";
import { readLandSummary } from "@/lib/sale-land-report.server";

const paramsSchema = z.object({ id: z.string().guid() });

/**
 * Résumé « La parcelle » d'une vente, s'il est prêt (`LandSummaryResponse`). Aucune source n'est interrogée : sur
 * `pending`, c'est `GET …/land-report` qui calcule le dossier. Mêmes droits et mêmes refus que cette route.
 */
export const GET = apiRoute<{ id: string }>(
  {
    scope: "land-summary.sale",
    fallbackMessage: "Le résumé de la parcelle est momentanément indisponible.",
    fallbackStatus: 503,
    versionedApi: true,
  },
  async (request, { api, params }) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    const { id } = paramsSchema.parse(params);
    const { door } = await assertLandReportAccess(auth, id);
    // Seule lecture qui contrôle la visibilité de la vente : le résumé est ensuite lu avec le rôle de service.
    await getSaleForDoor(auth, id, door);
    await enforceUserRateLimit({
      userId: auth.userId,
      context: api,
      bucketKey: "land-summary",
      limit: 12,
      windowSeconds: 60,
    });
    return readLandSummary(id);
  },
);
