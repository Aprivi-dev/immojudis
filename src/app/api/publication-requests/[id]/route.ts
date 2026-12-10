import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api-route";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { getPublicationRequest } from "@/lib/publication-requests";
import { enforceUserRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";

export const GET = apiRoute<{ id: string }>(
  {
    scope: "api.publication-requests.read",
    fallbackMessage: "Demande de publication indisponible",
    emptyBody: { request: null },
  },
  async (request, { api, params }) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "publication-requests.read",
      ...RATE_LIMIT_POLICIES.compute,
      context: api,
    });
    return NextResponse.json(await getPublicationRequest({ auth, requestId: params.id }), {
      headers: { "referrer-policy": "no-referrer" },
    });
  },
);
