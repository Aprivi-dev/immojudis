import { z } from "zod";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { NotFoundError } from "@/lib/api-errors";
import { apiRoute } from "@/lib/api-route";
import { getSaleForDoor } from "@/lib/entitlements.server";
import { LAND_PHOTO_PERIODS } from "@/lib/land-photo";
import { fetchLandPhoto } from "@/lib/land-photo.server";
import { assertLandReportAccess } from "@/lib/land-report-access.server";
import { enforceDailyOperationLimits, enforceUserRateLimit } from "@/lib/rate-limit";
import { readLandSummary } from "@/lib/sale-land-report.server";

const paramsSchema = z.object({
  id: z.string().guid(),
  period: z.enum(LAND_PHOTO_PERIODS),
});

/**
 * Photo aérienne de la parcelle d'une vente (`?period=1950|2000|recent`), mêmes droits et mêmes refus que
 * `GET …/land-summary` ; l'année de prise de vue est dans `x-photo-year`, l'emprise de la photo dans `x-photo-frame`. 404 sans parcelle retenue (le résumé n'en porte
 * alors aucune : vente exclue, passée, parcelle à confirmer) ou sans photo à cette date. Jamais gardée par le navigateur :
 * l'adresse ne change pas quand la parcelle est corrigée ou la vente exclue.
 */
export const GET = apiRoute<{ id: string }>(
  {
    scope: "land-photo.sale",
    fallbackMessage: "Les photos aériennes sont momentanément indisponibles.",
    fallbackStatus: 503,
    versionedApi: true,
  },
  async (request, { api, params }) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    const { id, period } = paramsSchema.parse({
      ...params,
      period: new URL(request.url).searchParams.get("period"),
    });
    const { door, plan } = await assertLandReportAccess(auth, id);
    // Seule lecture qui contrôle la visibilité de la vente : le résumé est ensuite lu avec le rôle de service.
    await getSaleForDoor(auth, id, door);
    await enforceUserRateLimit({
      userId: auth.userId,
      context: api,
      bucketKey: "land-photo",
      limit: 30,
      windowSeconds: 60,
    });
    await enforceDailyOperationLimits({
      request,
      userId: auth.userId,
      operation: "landPhoto",
      launchOffer: plan.launchOffer === true,
    });
    const answer = await readLandSummary(id);
    const parcels = answer.status === "ready" ? answer.summary.parcels : [];
    const photo = await fetchLandPhoto(
      parcels.map(({ geometry }) => geometry),
      period,
    );
    if (!photo) throw new NotFoundError("Pas de photo aérienne à cette date.");
    return new Response(photo.image, {
      headers: {
        "content-type": "image/webp",
        "x-photo-frame": photo.bbox.join(","),
        ...(photo.year ? { "x-photo-year": String(photo.year) } : {}),
      },
    });
  },
);
