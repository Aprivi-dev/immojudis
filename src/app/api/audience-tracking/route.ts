import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api-route";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { getAudienceTracking } from "@/lib/audience-tracking";
import { enforceUserRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";

export const GET = apiRoute(
  { scope: "api.audience-tracking", fallbackMessage: "Suivi d'audience indisponible" },
  async (request, { api }) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "audience-tracking",
      ...RATE_LIMIT_POLICIES.compute,
      context: api,
    });
    const url = new URL(request.url);
    const response = await getAudienceTracking({
      auth,
      includeArchived: url.searchParams.get("includeArchived") === "true",
    });

    return NextResponse.json(response, {
      headers: {
        "x-immojudis-audience-workspaces": String(response.summary.totalWorkspaces),
      },
    });
  },
);
